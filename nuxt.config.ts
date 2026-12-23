// https://nuxt.com/docs/api/configuration/nuxt-config
import type { NuxtConfig } from "nuxt/schema";
import { fileURLToPath } from "url";
import { THEME_STORAGE_KEY } from "./shared/utils/theme";

const convexUrls = {
  development: "https://hip-caribou-985.convex.cloud",
  production: "https://tidy-fox-761.convex.cloud",
} as const;

type NuxtConfigWithEnvironments = NuxtConfig & {
  $development?: { convex: { url: string } };
  $production?: { convex: { url: string } };
};

export default {
  compatibilityDate: "2025-07-15",
  ssr: false,
  devtools: { enabled: false },
  app: {
    head: {
      htmlAttrs: { lang: "en" },
      viewport: "width=device-width, initial-scale=1, viewport-fit=cover",
      link: [
        { rel: "manifest", href: "/manifest.webmanifest" },
        { rel: "apple-touch-icon", href: "/funds-192.png" },
        { rel: "icon", href: "/funds-192.png" },
      ],
      script: [
        {
          innerHTML: `(function(){try{var t=localStorage.getItem('${THEME_STORAGE_KEY}');if(t==='light'||t==='dark'){document.documentElement.dataset.modeTheme=t;}}catch(e){}})();`,
        },
      ],
    },
  },
  experimental: {
    viteEnvironmentApi: true,
  },
  modules: ["convex-nuxt", "nitro-cloudflare-dev", "@vueuse/nuxt"],

  alias: {
    "@generated": fileURLToPath(new URL("./convex/_generated/", import.meta.url)),
  },

  css: ["~/assets/css/main.css"],

  vite: {
    optimizeDeps: {
      include: [
        "@tanstack/charts",
        "@tanstack/charts/d3/shape",
        "@tanstack/charts/focus",
        "@tanstack/charts/mark/decorative",
        "@tanstack/charts/scales/band",
        "@tanstack/charts/scales/linear",
        "@tanstack/charts/tooltip",
        "@tanstack/charts/vue",
        "vue-draggable-plus",
      ],
    },
  },

  runtimeConfig: {
    convexDeployment: "",
    public: {
      convexUrl: "",
      convexSiteUrl: "",
    },
  },

  $development: {
    convex: {
      url: convexUrls.development,
    },
  },

  $production: {
    convex: {
      url: convexUrls.production,
    },
  },

  nitro: {
    preset: "cloudflare_module",

    cloudflare: {
      deployConfig: true,
      nodeCompat: true,
    },
  },
} satisfies NuxtConfigWithEnvironments;
