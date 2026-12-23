<script setup lang="ts">
import { computed } from "vue";
import BrandWordmark from "./brand-wordmark.vue";
import HouseholdAvatars from "./household-avatars.vue";

const { members } = useHousehold();

const navItems = [
  { to: "/home", label: "Today", icon: "today" },
  { to: "/history", label: "History", icon: "history" },
  { to: "/bills", label: "Bills", icon: "bills" },
  { to: "/plan", label: "Plan", icon: "plan" },
  { to: "/household", label: "Settings", icon: "settings" },
] as const;

const memberList = computed(() => members.value ?? []);
</script>

<template>
  <nav class="app-nav" aria-label="Main">
    <div class="app-nav__brand">
      <BrandWordmark class="app-nav__brand-mark" layout="mark" dark-chrome />
      <BrandWordmark
        class="app-nav__brand-full"
        layout="inline"
        dark-chrome
        subtitle="SHARED HOUSEHOLD LEDGER"
      />
    </div>

    <div class="app-nav__list">
      <NuxtLink v-for="item in navItems" :key="item.to" :to="item.to" class="app-nav__link">
        <span class="app-nav__mark app-nav__mark--tl" aria-hidden="true" />
        <span class="app-nav__mark app-nav__mark--tr" aria-hidden="true" />
        <span class="app-nav__mark app-nav__mark--bl" aria-hidden="true" />
        <span class="app-nav__mark app-nav__mark--br" aria-hidden="true" />

        <svg
          v-if="item.icon === 'today'"
          class="app-nav__icon"
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-7h-6v7H4a1 1 0 0 1-1-1z" />
        </svg>
        <svg
          v-else-if="item.icon === 'history'"
          class="app-nav__icon"
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <rect x="3" y="5" width="18" height="16" rx="1.5" />
          <path d="M7.5 3v4m9-4v4M3 10h18m-13 4.5h3m3 0h2" />
        </svg>
        <svg
          v-else-if="item.icon === 'bills'"
          class="app-nav__icon"
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <path d="M5 3h14v18l-3.5-2-3.5 2-3.5-2L5 21zM9 8h6M9 12h6" />
        </svg>
        <svg
          v-else-if="item.icon === 'plan'"
          class="app-nav__icon"
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <path d="M3 17l6-6 4 4 8-8M16 7h5v5" />
        </svg>
        <svg v-else class="app-nav__icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 7h4m6 0h8M3 17h8m6 0h4" />
          <circle cx="10" cy="7" r="3" />
          <circle cx="14" cy="17" r="3" />
        </svg>

        <span class="app-nav__label">{{ item.label }}</span>
      </NuxtLink>
    </div>

    <div class="app-nav__footer">
      <HouseholdAvatars :members="memberList" show-names dark-chrome overline="HOUSEHOLD" />
    </div>
  </nav>
</template>

<style scoped>
@layer blocks {
  .app-nav {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 40;
    background-color: var(--bg-nav);
    color: var(--nav-fg);
    border-top: 1px solid var(--nav-border);
    box-shadow: var(--shadow-nav);
    padding: 6px 8px calc(6px + env(safe-area-inset-bottom));
  }

  .app-nav__brand,
  .app-nav__footer {
    display: none;
  }

  .app-nav__list {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 2px;
    max-width: 560px;
    margin-inline: auto;
  }

  .app-nav__link {
    position: relative;
    display: grid;
    justify-items: center;
    align-content: center;
    gap: 4px;
    min-width: 0;
    min-height: 52px;
    padding: 6px 2px;
    color: var(--nav-fg);
    text-decoration: none;
    border: 1px solid transparent;
    transition:
      color 120ms ease,
      background-color 120ms ease,
      border-color 120ms ease;
  }

  .app-nav__link:hover {
    color: var(--nav-fg-active);
    text-decoration: none;
  }

  .app-nav__link:focus-visible {
    outline: 2px solid var(--nav-fg-active);
    outline-offset: -2px;
  }

  .app-nav__link.router-link-active {
    color: var(--nav-fg-active);
    background-color: var(--nav-surface-active);
    border-color: var(--nav-border);
  }

  .app-nav__icon {
    width: 19px;
    height: 19px;
    stroke-width: 1.65;
  }

  .app-nav__label {
    font-family: var(--font-mono);
    font-size: min(0.625rem, 3vw);
    font-weight: 500;
    letter-spacing: 0.01em;
    line-height: 1.1;
    white-space: nowrap;
  }

  /* Active tab Blueprint registration marks */
  .app-nav__mark {
    display: none;
    position: absolute;
    width: 4px;
    height: 4px;
    border: 1px solid var(--nav-mark-border);
    background-color: var(--bg-nav);
    pointer-events: none;
  }

  .app-nav__link.router-link-active .app-nav__mark {
    display: block;
  }

  .app-nav__mark--tl {
    top: 0;
    left: 0;
  }

  .app-nav__mark--tr {
    top: 0;
    right: 0;
  }

  .app-nav__mark--bl {
    bottom: 0;
    left: 0;
  }

  .app-nav__mark--br {
    bottom: 0;
    right: 0;
  }

  /* Tablet Rail (768px - 1199px) */
  @media (min-width: 768px) {
    .app-nav {
      top: 0;
      right: auto;
      bottom: 0;
      width: var(--nav-rail-width);
      display: flex;
      flex-direction: column;
      align-items: stretch;
      border-top: 0;
      border-right: 1px solid var(--nav-border);
      box-shadow: none;
      padding: var(--space-xl) var(--space-sm);
      gap: var(--space-2xl);
    }

    .app-nav__brand {
      display: flex;
      justify-content: center;
      padding-bottom: var(--space-lg);
      border-bottom: 1px solid var(--nav-border);
    }

    .app-nav__brand .app-nav__brand-mark {
      display: inline-flex;
    }

    .app-nav__brand .app-nav__brand-full {
      display: none;
    }

    .app-nav__list {
      grid-template-columns: minmax(0, 1fr);
      gap: var(--space-sm);
      max-width: none;
      margin-inline: 0;
    }

    .app-nav__link {
      min-height: 60px;
      padding: var(--space-sm) var(--space-xs);
    }

    .app-nav__label {
      font-size: 0.625rem;
      letter-spacing: 0.04em;
    }
  }

  /* Desktop Sidebar (>= 1200px) */
  @media (min-width: 1200px) {
    .app-nav {
      width: var(--nav-sidebar-width);
      padding: var(--space-2xl) var(--space-lg);
    }

    .app-nav__brand {
      justify-content: flex-start;
      padding: 0 var(--space-xs) var(--space-xl);
    }

    .app-nav__brand .app-nav__brand-mark {
      display: none;
    }

    .app-nav__brand .app-nav__brand-full {
      display: inline-flex;
    }

    .app-nav__link {
      display: flex;
      align-items: center;
      justify-content: flex-start;
      gap: var(--space-md);
      min-height: 44px;
      padding: 0 var(--space-md);
    }

    .app-nav__label {
      font-family: var(--font-body);
      font-size: var(--text-body);
      font-weight: 500;
      letter-spacing: 0;
    }

    .app-nav__footer {
      display: block;
      margin-top: auto;
      padding: var(--space-lg) var(--space-xs) 0;
      border-top: 1px solid var(--nav-border);
    }
  }
}
</style>
