/** Whether `row` is `pending` exactly as the host's own preparation saves it, with nothing changed since. */
export function preparedFrom(pending: unknown, row: unknown, same: (a: unknown, b: unknown) => boolean): boolean;
