import { Capacitor } from "@capacitor/core";


export function isNative(): boolean {
  return Capacitor.isNativePlatform();
}

export function isAndroid(): boolean {
  return isNative() && Capacitor.getPlatform() === "android";
}

export async function openExternal(url: string): Promise<void> {
  if (isNative()) {
    const { Browser } = await import("@capacitor/browser");
    await Browser.open({ url });
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

const PRODUCTION_HOSTS = ["startlineau.com", "organiser.startlineau.com", "admin.startlineau.com"];

export function isSameSite(url: URL, current: Location | URL = window.location): boolean {
  if (url.hostname === current.hostname) return true;
  return PRODUCTION_HOSTS.includes(url.hostname) && PRODUCTION_HOSTS.includes(current.hostname);
}

export function appLinkTarget(url: URL, current: Location | URL = window.location): string {
  return isSameSite(url, current) ? url.href : `${current.origin}${url.pathname}${url.search}${url.hash}`;
}

let shellReady = false;

export async function setUpNativeShell(): Promise<void> {
  if (!isNative() || shellReady) return;
  shellReady = true;

  const [{ App }, { Browser }, { SplashScreen }, { StatusBar, Style }, { nativeCallbackPath }] =
    await Promise.all([
      import("@capacitor/app"),
      import("@capacitor/browser"),
      import("@capacitor/splash-screen"),
      import("@capacitor/status-bar"),
      import("./native-oauth"),
    ]);

  await StatusBar.setStyle({ style: Style.Dark }).catch(() => {});
  if (isAndroid()) await StatusBar.setBackgroundColor({ color: "#141414" }).catch(() => {});
  await SplashScreen.hide().catch(() => {});

  await App.addListener("backButton", ({ canGoBack }) => {
    if (canGoBack) window.history.back();
    else void App.exitApp();
  });

  await App.addListener("appUrlOpen", ({ url }) => {
    const callback = nativeCallbackPath(url);
    if (callback) {
      void Browser.close().catch(() => {});
      window.location.assign(callback);
      return;
    }
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "https:") window.location.assign(appLinkTarget(parsed));
    } catch {
    }
  });
}
