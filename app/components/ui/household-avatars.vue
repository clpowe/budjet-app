<script setup lang="ts">
import { computed } from "vue";

export interface HouseholdAvatarMember {
  _id?: string;
  name?: string | null;
  email?: string | null;
}

const props = withDefaults(
  defineProps<{
    members?: HouseholdAvatarMember[];
    showNames?: boolean;
    darkChrome?: boolean;
    overline?: string;
  }>(),
  {
    members: () => [],
    showNames: false,
    darkChrome: false,
    overline: undefined,
  },
);

function getDisplayName(member: HouseholdAvatarMember): string {
  const trimmed = member.name?.trim();
  if (trimmed) return trimmed;
  const emailName = member.email?.split("@")[0]?.trim();
  return emailName || "Member";
}

function getFirstName(member: HouseholdAvatarMember): string {
  const trimmed = member.name?.trim();
  if (trimmed) return trimmed.split(/\s+/)[0] || trimmed;
  const emailName = member.email?.split("@")[0]?.trim();
  return emailName || "Member";
}

function getInitial(member: HouseholdAvatarMember): string {
  return getDisplayName(member).charAt(0).toUpperCase() || "?";
}

const visibleMembers = computed(() =>
  props.members.slice(0, 3).map((member, index) => ({
    key: member._id ?? `${getDisplayName(member)}-${index}`,
    name: getDisplayName(member),
    initial: getInitial(member),
  })),
);

const namesLabel = computed(() => {
  if (props.members.length === 0) return "Household";
  return props.members.map(getFirstName).join(" & ");
});

const fullAriaLabel = computed(() =>
  props.members.length > 0
    ? `Household members: ${props.members.map(getDisplayName).join(" & ")}`
    : "Household members",
);
</script>

<template>
  <div
    class="household-avatars"
    :class="{ 'household-avatars--dark': darkChrome }"
    :role="showNames ? 'group' : 'img'"
    :aria-label="fullAriaLabel"
  >
    <div class="household-avatars__stack" aria-hidden="true">
      <span
        v-for="(member, index) in visibleMembers"
        :key="member.key"
        class="household-avatars__badge"
        :class="index % 2 === 0 ? 'household-avatars__badge--a' : 'household-avatars__badge--b'"
      >
        {{ member.initial }}
      </span>
      <span
        v-if="visibleMembers.length === 0"
        class="household-avatars__badge household-avatars__badge--a"
      >
        H
      </span>
    </div>

    <div v-if="showNames" class="household-avatars__meta">
      <span v-if="overline" class="household-avatars__overline u-overline">{{ overline }}</span>
      <span class="household-avatars__names u-truncate">{{ namesLabel }}</span>
    </div>
  </div>
</template>

<style scoped>
@layer blocks {
  .household-avatars {
    display: inline-flex;
    align-items: center;
    gap: var(--space-sm);
    min-width: 0;
  }

  .household-avatars__stack {
    display: inline-flex;
    align-items: center;
    flex-shrink: 0;
  }

  .household-avatars__badge {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: var(--radius-pill);
    font-family: var(--font-mono);
    font-size: var(--text-caption);
    font-weight: 600;
    line-height: 1;
    border: 1px solid var(--border-ink);
  }

  .household-avatars__badge + .household-avatars__badge {
    margin-left: -8px;
  }

  .household-avatars__badge--a {
    background-color: var(--avatar-a-bg);
    color: var(--avatar-a-fg);
    border-color: var(--avatar-a-bg);
    z-index: 2;
  }

  .household-avatars__badge--b {
    background-color: var(--avatar-b-bg);
    color: var(--avatar-b-fg);
    border-color: var(--border-ink);
    z-index: 1;
  }

  .household-avatars--dark .household-avatars__badge--a {
    background-color: var(--nav-monogram-bg);
    color: var(--nav-monogram-fg);
    border-color: var(--nav-monogram-bg);
  }

  .household-avatars--dark .household-avatars__badge--b {
    background-color: var(--bg-nav);
    color: var(--nav-fg-active);
    border-color: var(--nav-mark-border);
  }

  .household-avatars__meta {
    display: grid;
    gap: 2px;
    min-width: 0;
  }

  .household-avatars__overline {
    font-size: 0.625rem;
    letter-spacing: 0.08em;
    color: var(--text-muted);
  }

  .household-avatars--dark .household-avatars__overline {
    color: var(--nav-fg);
  }

  .household-avatars__names {
    font-size: var(--text-body);
    font-weight: 500;
    color: var(--text-primary);
    line-height: 1.25;
  }

  .household-avatars--dark .household-avatars__names {
    color: var(--nav-fg-active);
  }
}
</style>
