const timeFormatter = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const timeWithSecondsFormatter = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const shortDateFormatter = new Intl.DateTimeFormat(undefined, {
  day: '2-digit',
  month: '2-digit',
});

export const formatMessageTime = (timestamp: number): string =>
  timeFormatter.format(new Date(timestamp));

export const formatTimeWithSeconds = (timestamp: number): string =>
  timeWithSecondsFormatter.format(new Date(timestamp));

export const formatShortDate = (timestamp: number): string =>
  shortDateFormatter.format(new Date(timestamp));
