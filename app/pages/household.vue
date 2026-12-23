<script setup lang="ts">
import type { ThemePreference } from "../composables/use-theme";
import { getMemberInitial, trimMemberName } from "../utils/member-name";

const { household, members, effectiveTimeZone, updateTimeZone } = useHousehold();
const { user } = useConvexUser();
const { themePreference, setTheme } = useTheme();
const connected = useConnected(() => false);

const inviteFeedback = shallowRef<string | null>(null);
const inviteIsError = shallowRef(false);
let feedbackTimeout: ReturnType<typeof setTimeout> | undefined;

const fallbackTimeZones = [
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "America/Phoenix",
  "Pacific/Honolulu",
];

const timeZoneOptions = shallowRef(fallbackTimeZones);
const timeZoneFeedback = shallowRef<string | null>(null);
const timeZoneIsError = shallowRef(false);
const isUpdatingTimeZone = shallowRef(false);

const themeOptions = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

const activeThemePreference = computed<ThemePreference>(() => {
  const pref = themePreference.value;
  return pref === "light" || pref === "dark" || pref === "system" ? pref : "system";
});

const onThemeChange = (value: string) => {
  if (value === "system" || value === "light" || value === "dark") {
    setTheme(value as ThemePreference);
  }
};

const selectedTimeZone = computed(() => {
  return household.value?.pendingTimeZone ?? effectiveTimeZone.value;
});

const pendingTimeZoneMessage = computed(() => {
  const pendingTimeZone = household.value?.pendingTimeZone;
  const effectiveAt = household.value?.pendingTimeZoneEffectiveAt;

  if (!pendingTimeZone || effectiveAt === undefined || effectiveTimeZone.value === pendingTimeZone)
    return null;

  const boundary = new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: effectiveTimeZone.value,
  }).format(new Date(effectiveAt));

  return `${pendingTimeZone} takes effect at ${boundary}.`;
});

onMounted(() => {
  if (typeof Intl.supportedValuesOf !== "function") return;

  timeZoneOptions.value = Intl.supportedValuesOf("timeZone");
});

onBeforeUnmount(() => {
  if (feedbackTimeout) {
    clearTimeout(feedbackTimeout);
  }
});

const requestTimeZone = async (event: Event) => {
  const timeZone = (event.target as HTMLSelectElement).value;

  if (!timeZone || timeZone === selectedTimeZone.value || isUpdatingTimeZone.value) return;

  isUpdatingTimeZone.value = true;
  timeZoneFeedback.value = null;
  timeZoneIsError.value = false;

  const result = await updateTimeZone(timeZone);

  isUpdatingTimeZone.value = false;

  if (!result.success) {
    timeZoneIsError.value = true;
    timeZoneFeedback.value = result.error;
    return;
  }

  timeZoneFeedback.value = "Timezone update saved.";
};

useHead({
  title: "Settings · the money talk",
  meta: [
    {
      name: "description",
      content: "Manage your household budget, members, timezone, and appearance on the money talk.",
    },
  ],
});

const isOwner = computed(() => user.value?.role === "owner");
const inviteCode = computed(() => household.value?.inviteCode ?? "");
const householdName = computed(() => household.value?.name ?? "Your household");

const orderedMembers = computed(() => {
  return [...(members.value ?? [])].sort((left, right) => {
    if (left.role === right.role) {
      return (left.name ?? left.email).localeCompare(right.name ?? right.email);
    }

    return left.role === "owner" ? -1 : 1;
  });
});

const memberCountLabel = computed(() => {
  const count = orderedMembers.value.length;
  return `${count} ${count === 1 ? "member" : "members"}`;
});

const displayName = (member: { name?: string; email: string }) =>
  trimMemberName(member.name) || member.email;

const memberInitial = (member: { name?: string; email: string }) =>
  getMemberInitial(displayName(member));

const showFeedback = (message: string, isError = false) => {
  inviteIsError.value = isError;
  inviteFeedback.value = message;

  if (feedbackTimeout) {
    clearTimeout(feedbackTimeout);
  }

  feedbackTimeout = setTimeout(() => {
    inviteFeedback.value = null;
    inviteIsError.value = false;
  }, 3000);
};

const copyInviteCode = async () => {
  if (!inviteCode.value) return;

  try {
    await navigator.clipboard.writeText(inviteCode.value);
    showFeedback("Invite code copied.");
  } catch {
    showFeedback("Couldn’t copy the code. Select it and copy it manually.", true);
  }
};

const shareInvite = async () => {
  if (!inviteCode.value) return;

  const message = `Join ${householdName.value} on the money talk with invite code ${inviteCode.value}.`;

  if (navigator.share) {
    try {
      await navigator.share({
        title: `Join ${householdName.value} on the money talk`,
        text: message,
      });
      showFeedback("Invite shared.");
      return;
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
    }
  }

  await copyInviteCode();
};
</script>

<template>
  <div class="settings-page c-stack">
    <header class="settings-header c-split">
      <div class="settings-header__copy c-stack">
        <p class="u-overline u-muted u-truncate">{{ householdName }} · Configuration</p>
        <h1>Settings</h1>
      </div>
      <UiHouseholdAvatars :members="orderedMembers" class="settings-header__avatars" />
    </header>

    <div class="c-ledger-grid settings-grid">
      <div class="c-stack settings-column">
        <BudgetPreferences v-if="household?.allowanceCents" :cents="household.allowanceCents" />

        <section class="c-stack settings-section" aria-labelledby="household-members-heading">
          <div class="c-split">
            <h2 id="household-members-heading">Household</h2>
            <span class="u-overline u-muted u-tabular">{{ memberCountLabel }}</span>
          </div>

          <div v-if="orderedMembers.length > 0" class="member-list c-stack">
            <article
              v-for="(member, index) in orderedMembers"
              :key="member._id"
              class="c-card member-row"
              data-state="compact"
            >
              <span
                class="member-avatar u-mono"
                :class="index % 2 === 0 ? 'member-avatar--a' : 'member-avatar--b'"
                aria-hidden="true"
              >
                {{ memberInitial(member) }}
              </span>

              <div class="member-row__info">
                <p class="member-row__name u-truncate">
                  {{ displayName(member) }}
                  <span v-if="member._id === user?._id" class="u-caption u-muted"> · You</span>
                </p>
                <p class="member-row__email u-mono u-caption u-muted u-truncate">
                  {{ member.email }}
                </p>
              </div>

              <UiStatusBadge
                :tone="member.role === 'owner' ? 'payday' : 'neutral'"
                :label="member.role === 'owner' ? 'OWNER' : 'MEMBER'"
              />
            </article>
          </div>
          <p v-else class="c-card u-caption u-muted" data-state="compact">
            Loading household members…
          </p>
        </section>

        <section
          v-if="inviteCode"
          class="c-card invite-card c-stack"
          aria-labelledby="invite-heading"
        >
          <div class="invite-card__head c-stack">
            <p class="u-overline u-muted">Invite code</p>
            <h3 id="invite-heading">Invite someone</h3>
            <p class="u-caption u-muted">
              Choose “Join existing” during setup and enter this code.
            </p>
          </div>

          <output class="invite-code u-mono" aria-label="Household invite code">
            {{ inviteCode }}
          </output>

          <div class="invite-actions">
            <button type="button" class="btn" data-variant="secondary" @click="copyInviteCode">
              Copy code
            </button>
            <button type="button" class="btn" data-variant="primary" @click="shareInvite">
              Share invite
            </button>
          </div>

          <p
            role="status"
            class="u-caption"
            :class="
              inviteFeedback ? (inviteIsError ? 'u-danger' : 'u-payday') : 'u-visually-hidden'
            "
          >
            {{ inviteFeedback }}
          </p>
        </section>
      </div>

      <div class="c-stack settings-column">
        <section class="c-card settings-card c-stack" aria-labelledby="timezone-heading">
          <div class="settings-card__head c-stack">
            <p class="u-overline u-muted">Household timezone</p>
            <h2 id="timezone-heading">Resets at midnight</h2>
            <p class="u-caption u-muted">
              The budget resets at midnight in <span class="u-mono">{{ effectiveTimeZone }}</span
              >.
            </p>
          </div>

          <select
            v-if="isOwner"
            aria-label="Timezone"
            data-test="time-zone-select"
            :value="selectedTimeZone"
            :disabled="!connected || isUpdatingTimeZone || !household"
            @change="requestTimeZone"
          >
            <option v-for="zone in timeZoneOptions" :key="zone" :value="zone">
              {{ zone }}
            </option>
          </select>
          <p v-else class="settings-notice u-caption u-muted">
            Only the household owner can change the budget timezone.
          </p>

          <UiAlertBanner
            v-if="pendingTimeZoneMessage"
            tone="offline"
            role="status"
            :title="pendingTimeZoneMessage"
          />

          <p
            role="status"
            class="u-caption"
            :class="
              timeZoneFeedback ? (timeZoneIsError ? 'u-danger' : 'u-payday') : 'u-visually-hidden'
            "
          >
            {{ timeZoneFeedback }}
          </p>
        </section>

        <section class="c-card settings-card c-stack" aria-labelledby="appearance-heading">
          <div class="settings-card__head c-stack">
            <p class="u-overline u-muted">Appearance</p>
            <h2 id="appearance-heading">Theme</h2>
          </div>

          <UiSegmentedSwitcher
            :model-value="activeThemePreference"
            :options="themeOptions"
            aria-label="Color theme"
            @update:model-value="onThemeChange"
          />

          <p class="u-caption u-muted">Matches your device setting when set to System.</p>
        </section>

        <section class="c-stack settings-section" aria-labelledby="account-heading">
          <h2 id="account-heading">Account</h2>

          <div class="c-card account-card c-stack" data-state="compact">
            <div v-if="user?.name || user?.email" class="account-card__profile">
              <p v-if="user?.name" class="account-card__name u-truncate">{{ user.name }}</p>
              <p v-if="user?.email" class="u-mono u-caption u-muted u-truncate">
                {{ user.email }}
              </p>
            </div>
            <AccountExit />
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
@layer blocks {
  .settings-page {
    --stack-space: var(--space-xl);
  }

  .settings-header {
    align-items: flex-end;
  }

  .settings-header__copy {
    --stack-space: var(--space-xs);
  }

  @media (min-width: 1200px) {
    .settings-header__avatars {
      display: none;
    }
  }

  .settings-grid {
    --grid-cols: minmax(0, 1fr) minmax(0, 1fr);
  }

  .settings-column {
    --stack-space: var(--space-xl);
  }

  .settings-section {
    --stack-space: var(--space-sm);
  }

  .settings-card,
  .invite-card {
    --stack-space: var(--space-md);
  }

  .settings-card__head,
  .invite-card__head {
    --stack-space: var(--space-xs);
  }

  .member-list {
    --stack-space: var(--space-sm);
  }

  .member-row {
    display: flex;
    align-items: center;
    gap: var(--space-md);
  }

  .member-avatar {
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    flex-shrink: 0;
    border-radius: var(--radius-pill);
    border: 1px solid var(--border-ink);
    font-size: var(--text-caption);
    font-weight: 600;
    line-height: 1;
  }

  .member-avatar--a {
    background-color: var(--avatar-a-bg);
    color: var(--avatar-a-fg);
    border-color: var(--avatar-a-bg);
  }

  .member-avatar--b {
    background-color: var(--avatar-b-bg);
    color: var(--avatar-b-fg);
    border-color: var(--border-ink);
  }

  .member-row__info {
    flex: 1 1 auto;
    min-width: 0;
    display: grid;
    gap: 2px;
  }

  .member-row__name {
    color: var(--text-primary);
    font-size: var(--text-body-strong);
    font-weight: 600;
    line-height: 1.25;
  }

  .member-row__email {
    line-height: 1.25;
  }

  .invite-code {
    display: block;
    width: 100%;
    padding: var(--space-md) var(--space-lg);
    border: 1px dashed var(--border-strong);
    border-radius: var(--radius-md);
    background-color: var(--bg-subtle);
    color: var(--text-primary);
    font-size: var(--text-mono-code);
    font-weight: 600;
    letter-spacing: 0.2em;
    text-align: center;
    user-select: all;
  }

  .invite-actions {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--space-sm);
  }

  .settings-notice {
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-md);
    background-color: var(--bg-subtle);
  }

  .account-card {
    --stack-space: var(--space-md);
  }

  .account-card__profile {
    display: grid;
    gap: 2px;
    min-width: 0;
  }

  .account-card__name {
    color: var(--text-primary);
    font-size: var(--text-body-strong);
    font-weight: 600;
  }
}
</style>
