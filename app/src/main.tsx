// Must run before any module that reads localStorage (e.g. the store seed):
// migrates pre-rebrand `owf_*` keys to `ugs_*` so dev data survives the rename.
import "./lib/legacyStorageMigration";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@xyflow/react/dist/style.css";
import "./styles/fonts.css";
import "./styles/global.css";
import { initializeSecureStorage, secureStorageAvailable } from "@/lib/secureStorage";
import {
  notifySecureStorageStatusChanged,
} from "@/lib/secureStorageRecovery";
import {
  promiseWithTimeout,
  renderBootError,
  renderBootSplash,
  runInitializersSettled,
} from "@/lib/bootResilience";
import { installQuitFlushHandler, registerQuitFlushTask } from "@/lib/quitFlush";
import { flushComposerDraftsOnQuit } from "@/store/composerDraftPersistence";
import { initializeGenerationSettingsStore } from "@/lib/generationSettingsStore";
import { initializeGatewayConfigStore } from "@/lib/gatewayConfig";
import { initializeApiConfigStore, syncGatewayFromProviders } from "@/lib/apiConfig";
import { initializePersonalInstructionsStore } from "@/lib/composerStorage";
import { refreshModelPricing } from "@/lib/modelPricing";
import { startUiPerformanceMonitor } from "@/lib/uiPerformance";

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Root element #root not found");
}

const SECURE_STORAGE_BOOT_TIMEOUT_MS = 15_000;

async function bootstrap(): Promise<void> {
  const root = rootEl!;
  const splashCleanup = renderBootSplash(root);
  try {
    const secureTask = initializeSecureStorage().catch((error) => {
      console.warn("[bootstrap] secure storage initialization failed", error);
    });
    const secureOutcome = await promiseWithTimeout(secureTask, SECURE_STORAGE_BOOT_TIMEOUT_MS);
    if (secureOutcome.timedOut) {
      console.warn(
        "[bootstrap] secure storage timed out; continuing in safe mode without secret overwrite",
      );
      void secureTask.then(() => {
        notifySecureStorageStatusChanged();
        if (secureStorageAvailable() && typeof window !== "undefined") {
          window.dispatchEvent(new Event("ugs:gateway-config-changed"));
        }
      });
    }
    await runInitializersSettled("store", [
      () => initializeGenerationSettingsStore(),
      () => initializeGatewayConfigStore(),
    ]);
    await runInitializersSettled("api-config", [() => initializeApiConfigStore()]);
    try {
      syncGatewayFromProviders();
    } catch (error) {
      console.warn("[bootstrap] syncGatewayFromProviders failed", error);
    }
    await runInitializersSettled("personal-instructions", [
      () => initializePersonalInstructionsStore(),
    ]);
    void installQuitFlushHandler();
    registerQuitFlushTask(flushComposerDraftsOnQuit);
    const [{ default: App }, { applyAppearance }, { useStore }] =
      await Promise.all([
        import("./App"),
        import("@/lib/appearance"),
        import("@/store/useStore"),
      ]);

    applyAppearance(useStore.getState().appearance);

    root.replaceChildren();
    createRoot(root).render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
    notifySecureStorageStatusChanged();

    void import('@/lib/sessionChanges').then(({ prunePersistedSessionChangesCache }) => prunePersistedSessionChangesCache());

    void refreshModelPricing();
  } catch (error) {
    console.error("[bootstrap] startup failed", error);
    renderBootError(root, error);
  } finally {
    splashCleanup();
  }
}

// Start before hydration so cold-start stalls are observable as well. The
// monitor is optional, numeric-only and never delays bootstrap or quit flush.
const stopUiPerformanceMonitor = startUiPerformanceMonitor();
window.addEventListener("pagehide", stopUiPerformanceMonitor, { once: true });
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    window.removeEventListener("pagehide", stopUiPerformanceMonitor);
    stopUiPerformanceMonitor();
  });
}

void bootstrap();
