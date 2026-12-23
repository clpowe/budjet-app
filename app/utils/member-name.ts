export interface MemberIdentity {
  name?: string | null;
  email?: string | null;
}

export function trimMemberName(name?: string | null): string {
  return name?.trim() ?? "";
}

export function getMemberFirstName(name?: string | null): string {
  const trimmed = trimMemberName(name);
  if (!trimmed) return "";
  return trimmed.split(/\s+/)[0] || trimmed;
}

export function getMemberEmailPrefix(email?: string | null): string {
  return email?.split("@")[0]?.trim() ?? "";
}

export function getMemberInitial(displayName: string): string {
  return displayName.charAt(0).toUpperCase() || "?";
}

export function getMemberDisplayName(
  member: MemberIdentity,
  options?: { firstName?: boolean },
): string {
  const name = options?.firstName ? getMemberFirstName(member.name) : trimMemberName(member.name);
  return name || getMemberEmailPrefix(member.email) || "Member";
}
