import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.quickaxis.bizflo",
  appName: "BizFlow",
  webDir: "mobile-dist",
  server: {
    androidScheme: "https",
    allowNavigation: ["*.supabase.co", "*.vercel.app"],
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 1500,
      launchAutoHide: true,
      backgroundColor: "#030116",
      androidSplashResourceName: "splash",
      showSpinner: false,
    },
    CapacitorSQLite: {
      androidIsEncryption: false,
      androidBiometric: {
        biometricAuth: false,
      },
    },
    CapacitorUpdater: {
      autoUpdate: true,
      resetWhenUpdate: false,
    },
  },
};

export default config;
