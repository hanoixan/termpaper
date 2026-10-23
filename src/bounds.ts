/**
 * `list[index]`, for an index the caller knows is inside the list (a parallel array's, a position
 * found in it). Outside, it throws: an off-by-one fails where it happens, instead of yielding
 * undefined and, a step later, a NaN size or a missing pane (tsconfig's noUncheckedIndexedAccess).
 */
export function nth<T>(list: ArrayLike<T>, index: number): T {
  if (!Number.isInteger(index) || index < 0 || index >= list.length) {
    throw new RangeError(`index ${index} is outside a list of ${list.length}`);
  }
  return list[index] as T;
}
