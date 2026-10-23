#!/usr/bin/env perl
# Runs a command with a time limit, for scripts/ci-mac.sh:  perl ci-step-limit.pl <seconds> <command...>
# The command runs in a process group of its own. Past the limit, it and everything it started is
# killed: the group, and every descendant found then (tests start shells in sessions of their own,
# outside the group). After the command ends, whatever is left in its group goes too. The exit
# status is the command's, 124 on a timeout.
use strict;
use warnings;

my $limit = shift @ARGV;
die "usage: ci-step-limit.pl <seconds> <command...>\n" unless defined $limit && $limit =~ /^\d+$/ && @ARGV;

my $pid = fork() // die "fork: $!\n";
if ($pid == 0) {
  setpgrp(0, 0);
  exec { $ARGV[0] } @ARGV or die "exec $ARGV[0]: $!\n";
}

# Every process below $root, from one ps listing (pid and parent of each).
sub descendants {
  my ($root) = @_;
  my %children;
  for (`ps -A -o pid= -o ppid=`) {
    my ($p, $pp) = split ' ';
    push @{ $children{$pp} }, $p if defined $pp;
  }
  my @found;
  my @queue = ($root);
  while (defined(my $p = shift @queue)) {
    for my $c (@{ $children{$p} || [] }) { push @found, $c; push @queue, $c; }
  }
  return @found;
}

my $timed_out = 0;
$SIG{ALRM} = sub {
  $timed_out = 1;
  print STDERR "\n$limit s limit reached: stopping the step and what it started\n";
  my @tree = descendants($pid);
  kill 'KILL', -$pid;
  kill 'KILL', $pid, @tree;
};
alarm $limit;
waitpid($pid, 0);
my $status = $?;
alarm 0;
kill 'KILL', -$pid;    # anything still in its group
exit 124 if $timed_out;
exit($status & 127 ? 128 + ($status & 127) : $status >> 8);
