const meetingDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const meetingTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function todayMeetingDate(): string {
  const parts = meetingDate.formatToParts();
  const year = parts.find(({ type }) => type === "year")?.value;
  const month = parts.find(({ type }) => type === "month")?.value;
  const day = parts.find(({ type }) => type === "day")?.value;
  return `${year}-${month}-${day}`;
}

export function formatMeetingTime(heldAt: string | null): string {
  return heldAt ? meetingTime.format(new Date(heldAt)) : "";
}

export function formatMeetingDateTime(heldDate: string, heldAt: string | null): string {
  return heldAt ? `${heldDate} ${formatMeetingTime(heldAt)}` : heldDate;
}
