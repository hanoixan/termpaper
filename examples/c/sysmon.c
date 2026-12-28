/*
 * sysmon: live CPU and memory charts on a page whose history the program owns (examples/README.md). The C twin
 * of examples/sysmon.py (parity.py).
 *
 * The program reads the CPU's load and the memory in use once a second (Windows, Linux and macOS), or takes the
 * readings from a file (--samples), and sends each to its page (sysmon.html, line feed content, RFC 8) as an x
 * message (7.2); the page only draws them. The program keeps the history: one reading per column of the pane,
 * which it hears through a metadata subscription (ms, 5.4); it sends the whole history once the page has loaded,
 * so a page made again after a rebuild (6.6) shows it all. The page is removed when the program ends (l=r, 8.5).
 * q, --count N, the file's end or the terminal ending the item (closed, 7.3) stops it. Outside Termpaper, or with
 * consent denied, each reading prints as a line of text.
 */
#define TERMPAPER_IMPLEMENTATION
#include "../../clients/c/termpaper.h"
#include "common.h"
#include "pages.h"

#ifdef __APPLE__
#  include <mach/mach.h>
#  include <sys/sysctl.h>
#endif

#define PROGRAM "sysmon"
#define ROWS 5           /* the page's height in rows */
#define KEEP_LEAST 10    /* readings the history holds, at the least */
#define KEEP_MOST 1000   /* and at the most */

static const char USAGE[] =
    "usage: sysmon [--interval MS] [--count N] [--samples FILE]\n"
    "\n"
    "Charts the CPU's load and the memory in use, read once a second (--interval:\n"
    "10 to 60000 ms), until q or N readings. --samples takes the readings from FILE\n"
    "instead, a line each: the CPU and memory percent (0 to 100, one decimal at most).\n";

typedef struct { int cpu, memory; } reading;  /* in tenths of a percent */

static int clamp(int x, int least, int most) { return x < least ? least : x > most ? most : x; }

/* ---- readings from a file (--samples) ------------------------------------------------------------------- */

static reading *samples;
static size_t n_samples, next_sample;

/* A percent, 0 to 100 with one decimal at most, in tenths; -1 if it is not one (as sysmon.py's tenths). */
static int tenths(const char *text, size_t len) {
    size_t whole = 0;
    int value = 0;
    while (whole < len && text[whole] >= '0' && text[whole] <= '9') value = value * 10 + (text[whole++] - '0');
    if (whole < 1 || whole > 3) return -1;
    value *= 10;
    if (whole < len) {
        if (len != whole + 2 || text[whole] != '.' || text[whole + 1] < '0' || text[whole + 1] > '9') return -1;
        value += text[whole + 1] - '0';
    }
    return value <= 1000 ? value : -1;
}

/* Python's str.split() whitespace, in ASCII. */
static int space(char c) { return c == ' ' || (c >= '\t' && c <= '\r') || (c >= '\x1c' && c <= '\x1f'); }

/* Read the file's readings into `samples`: NULL, or an error message (free it with ex_free_error). Blank lines are
   skipped. */
static char *read_samples(const char *path) {
    size_t len, line = 1;
    unsigned char *data = ex_read_file(path, &len);
    if (!data) return ex_error("cannot read %s", path);
    samples = (reading *)malloc((len / 2 + 1) * sizeof *samples);  /* a reading takes 3 bytes at the least */
    if (!samples) { free(data); return ex_out_of_memory(); }
    for (size_t i = 0; i <= len; line++) {
        size_t end = i;
        int fields[3], n = 0;
        while (end < len && data[end] != '\n') end++;
        for (size_t j = i; j < end; ) {
            size_t start;
            while (j < end && space((char)data[j])) j++;
            if (j == end) break;
            start = j;
            while (j < end && !space((char)data[j])) j++;
            if (n < 3) fields[n] = tenths((const char *)data + start, j - start);
            n++;
        }
        if (n == 2 && fields[0] >= 0 && fields[1] >= 0) {
            samples[n_samples].cpu = fields[0];
            samples[n_samples++].memory = fields[1];
        } else if (n != 0) {
            free(data);
            return ex_error("%s, line %lu: expected two percents (0 to 100)", path, (unsigned long)line);
        }
        i = end + 1;
    }
    free(data);
    return NULL;
}

/* ---- readings of this machine ------------------------------------------------------------------------------ */

/* Idle and total CPU time since start-up, in the system's units. */
static void cpu_times(unsigned long long *idle, unsigned long long *total) {
#if defined(_WIN32)
    FILETIME i, k, u;
    GetSystemTimes(&i, &k, &u);
#  define FT(t) (((unsigned long long)(t).dwHighDateTime << 32) | (t).dwLowDateTime)
    *idle = FT(i);
    *total = FT(k) + FT(u);  /* kernel time includes idle time */
#  undef FT
#elif defined(__APPLE__)
    host_cpu_load_info_data_t load;
    mach_msg_type_number_t count = HOST_CPU_LOAD_INFO_COUNT;
    *idle = *total = 0;
    if (host_statistics(mach_host_self(), HOST_CPU_LOAD_INFO, (host_info_t)&load, &count) != KERN_SUCCESS) return;
    *idle = load.cpu_ticks[CPU_STATE_IDLE];
    for (int s = 0; s < CPU_STATE_MAX; s++) *total += load.cpu_ticks[s];
#else
    unsigned long long f[10] = { 0 };
    FILE *stat = fopen("/proc/stat", "r");
    *idle = *total = 0;
    if (!stat) return;
    if (fscanf(stat, "cpu %llu %llu %llu %llu %llu %llu %llu %llu %llu %llu", &f[0], &f[1], &f[2], &f[3], &f[4],
               &f[5], &f[6], &f[7], &f[8], &f[9]) >= 4) {
        for (int i = 0; i < 10; i++) *total += f[i];
        *idle = f[3] + f[4];  /* idle and iowait */
    }
    fclose(stat);
#endif
}

/* The memory in use, in tenths of a percent. */
static int memory_tenths(void) {
    double total = 0, available = 0;
#if defined(_WIN32)
    MEMORYSTATUSEX status;
    status.dwLength = sizeof status;
    GlobalMemoryStatusEx(&status);
    return clamp((int)status.dwMemoryLoad * 10, 0, 1000);
#elif defined(__APPLE__)
    /* The pages free or inactive (host_statistics64 HOST_VM_INFO64) of all memory (hw.memsize). */
    uint64_t bytes = 0;
    size_t size = sizeof bytes;
    vm_statistics64_data_t vm;
    mach_msg_type_number_t count = HOST_VM_INFO64_COUNT;
    vm_size_t page_size = 0;
    sysctlbyname("hw.memsize", &bytes, &size, NULL, 0);
    host_statistics64(mach_host_self(), HOST_VM_INFO64, (host_info64_t)&vm, &count);
    host_page_size(mach_host_self(), &page_size);
    total = (double)bytes;
    available = (double)(vm.free_count + vm.inactive_count) * (double)page_size;
#else
    char line[256];
    double reclaimable = 0;  /* free and caches: where MemAvailable is missing (kernel before 3.14, WSL 1) */
    int has_available = 0;
    FILE *info = fopen("/proc/meminfo", "r");
    if (info) {
        while (fgets(line, sizeof line, info)) {
            unsigned long long kb;
            if (sscanf(line, "MemTotal: %llu", &kb) == 1) total = (double)kb;
            else if (sscanf(line, "MemAvailable: %llu", &kb) == 1) { available = (double)kb; has_available = 1; }
            else if (sscanf(line, "MemFree: %llu", &kb) == 1 || sscanf(line, "Buffers: %llu", &kb) == 1
                     || sscanf(line, "Cached: %llu", &kb) == 1 || sscanf(line, "SReclaimable: %llu", &kb) == 1)
                reclaimable += (double)kb;
        }
        fclose(info);
    }
    if (!has_available) available = reclaimable;
#endif
    return total <= 0 ? 0 : clamp(ex_round(1000.0 * (1.0 - available / total)), 0, 1000);
}

static unsigned long long last_idle, last_total;

static reading live(void) {
    unsigned long long idle, total;
    reading r;
    cpu_times(&idle, &total);
    r.cpu = total <= last_total ? 0
          : clamp(ex_round(1000.0 * (1.0 - (double)(idle - last_idle) / (double)(total - last_total))), 0, 1000);
    last_idle = idle;
    last_total = total;
    r.memory = memory_tenths();
    return r;
}

/* ---- the program ------------------------------------------------------------------------------------------- */

static termpaper_t *tp;
static int shown, keep = 80;
static reading history[KEEP_MOST + 1];  /* one more: a reading is added, then the oldest let go */
static int n_history;

/* For termpaper_subscribe: the pane's width, as an item "size". */
static void on_size(const termpaper_metadata_t *m, void *ctx) {
    char cols[16];
    (void)ctx;
    snprintf(cols, sizeof cols, "%d", m->cols);
    ex_push("size", cols, 0);
}

/* Keep the newest `keep` readings. */
static void trim(void) {
    if (n_history > keep) {
        memmove(history, history + (n_history - keep), (size_t)keep * sizeof *history);
        n_history = keep;
    }
}

/* Send the page the history: 0, or -1 if out of memory. */
static int send_history(void) {
    char *data = (char *)malloc((size_t)n_history * 14 + 40), *q;
    if (!data) return -1;
    q = data + sprintf(data, "{\"samples\":[");
    for (int i = 0; i < n_history; i++)
        q += sprintf(q, "%s[%d,%d]", i ? "," : "", history[i].cpu, history[i].memory);
    sprintf(q, "],\"keep\":%d}", keep);
    termpaper_send(tp, 0, "history", data);
    free(data);
    return 0;
}

static void percent(int value, char out[16]) { snprintf(out, 16, "%d.%d%%", value / 10, value % 10); }

/* Take a reading every `interval` seconds until q, Ctrl+C, the item's end, `stop` readings (0: none) or the
   readings' end: the number taken; -1 if out of memory. */
static long monitor(double interval, long stop, int from_file) {
    static ex_item item;
    long count = 0;
    double tick = ex_now() + interval;
    for (;;) {
        double left = tick - ex_now();
        int got = ex_wait(tp, "key,loaded,size,closed", left > 0 ? left : 0, &item);
        if (got < 0) return count;  /* Ctrl+C */
        if (got == 0) {             /* the timer */
            reading r;
            if (from_file) {
                if (next_sample == n_samples) return count;
                r = samples[next_sample++];
            } else {
                r = live();
            }
            count++;
            tick += interval;
            history[n_history++] = r;
            trim();
            if (shown) {
                char data[64];
                snprintf(data, sizeof data, "{\"sample\":[%d,%d],\"keep\":%d}", r.cpu, r.memory, keep);
                termpaper_send(tp, 0, "sample", data);
            } else {
                char cpu[16], memory[16];
                percent(r.cpu, cpu);
                percent(r.memory, memory);
                ex_printf("cpu %6s  memory %6s\r\n", cpu, memory);
            }
            if (count == stop) return count;
        } else if (!strcmp(item.kind, "closed")
                   || (!strcmp(item.kind, "key") && (!strcmp(item.value, "q") || !strcmp(item.value, "\x03")))) {
            return count;
        } else if (!strcmp(item.kind, "size")) {
            int cols = atoi(item.value);
            if (cols > 0) {
                keep = clamp(cols, KEEP_LEAST, KEEP_MOST);
                trim();
                if (send_history() < 0) return -1;
            }
        } else if (!strcmp(item.kind, "loaded")) {
            if (send_history() < 0) return -1;
        }
    }
}

int main(int argc, char **argv) {
    ex_meta m = { 0, 0, 0.0, 0.0, 0.0 };
    int interval = 1000;
    long stop = 0, count;
    const char *path = NULL;
    ex_catch_interrupt();  /* first: Ctrl+C from here on ends it with status 0, as KeyboardInterrupt in sysmon.py */
    ex_args(&argc, &argv);
    ex_setup_output();
    if (ex_wants_help(argc, argv)) { ex_write(USAGE); return 0; }
    for (int i = 1; i < argc; i += 2) {
        const char *arg = argv[i], *value;
        char *message = NULL;
        int code;
        if (strcmp(arg, "--interval") && strcmp(arg, "--count") && strcmp(arg, "--samples"))
            message = ex_strf("unknown argument %s", arg);
        else if (i + 1 == argc) message = ex_strf("%s needs a value", arg);
        if (message) {
            code = ex_fail(PROGRAM, message);
            free(message);
            return code;
        }
        value = argv[i + 1];
        if (!strcmp(arg, "--interval")) {
            if (!ex_digits(value, 5) || atoi(value) < 10 || atoi(value) > 60000)
                return ex_fail(PROGRAM, "--interval must be 10 to 60000 (milliseconds)");
            interval = atoi(value);
        } else if (!strcmp(arg, "--count")) {
            if (!ex_digits(value, 9) || atol(value) < 1) return ex_fail(PROGRAM, "--count must be 1 to 999999999");
            stop = atol(value);
        } else {
            path = value;
        }
    }
    if (path) {
        char *error = read_samples(path);
        if (error) {
            int code = ex_fail(PROGRAM, error);
            ex_free_error(error);
            return code;
        }
    } else {
        cpu_times(&last_idle, &last_total);
    }
    if (ex_interrupted()) return 0;
    shown = ex_connect(1, &tp, &m);
    if (!shown && ex_interrupted()) {  /* Ctrl+C while it waited: nothing more */
        termpaper_close(tp);
        return 0;
    }
    if (shown) {
        char *html = ex_page(PAGE_SYSMON, "{}");
        if (!html) {
            termpaper_close(tp);
            return ex_fail(PROGRAM, "out of memory");
        }
        keep = clamp(m.cols, KEEP_LEAST, KEEP_MOST);
        termpaper_on(tp, 0, "@loaded", ex_on_event, "loaded");
        termpaper_on(tp, 0, "closed", ex_on_event, "closed");
        termpaper_content_with(tp, 0, html, 0, ROWS - 1, &(termpaper_page_options_t){ .lifetime = "r", .signal_keys = 1 });
        free(html);
        termpaper_subscribe(tp, "c", on_size, NULL);
    }
    termpaper_on_input(tp, ex_on_key, NULL);
    count = monitor(interval / 1000.0, stop, path != NULL);
    if (count < 0) {
        termpaper_close(tp);
        return ex_fail(PROGRAM, "out of memory");
    }
    ex_printf("Stopped after %ld %s.\r\n", count, count == 1 ? "reading" : "readings");
    termpaper_close(tp);
    return 0;
}
