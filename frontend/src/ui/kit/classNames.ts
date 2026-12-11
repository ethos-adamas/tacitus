export const cn = (
  ...inputs: ReadonlyArray<string | false | null | undefined>
): string => inputs.filter(Boolean).join(' ');
