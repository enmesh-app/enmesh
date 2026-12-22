import { useEffect, useState } from "react";
import { Button } from "@enmesh/ui";
import { apiFetch } from "../../lib/api";

type Channel = "push" | "email" | "message" | "webhook";
type Settings = {
  channels: Channel[];
  subscriptionHash: string | null;
  capabilities: { push: boolean; relay: boolean; publicKey: string | null };
};
const endpoint = "/api/v1/alert-delivery";
const choices: { channel: Channel; label: string; note: string }[] = [
  { channel: "push", label: "Browser notifications", note: "Allow this browser to show print alerts." },
  { channel: "email", label: "Email", note: "Sent through the operator's alert relay to your account email." },
  { channel: "message", label: "Messaging", note: "Your operator's relay chooses the messaging destination." },
  { channel: "webhook", label: "Webhook", note: "Your operator's relay chooses the webhook destination." },
];

function vapidBytes(key: string): Uint8Array<ArrayBuffer> {
  const padded = key.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(key.length / 4) * 4, "=");
  const bytes = Uint8Array.from(atob(padded), char => char.charCodeAt(0));
  return new Uint8Array(bytes);
}

async function endpointHash(endpoint: string) {
  const bytes = new TextEncoder().encode(endpoint);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function AlertDelivery({ orgId, canManage }: { orgId: string; canManage: boolean }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [localHash, setLocalHash] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void apiFetch<Settings>(endpoint).then(value => { if (live) setSettings(value); })
      .catch(() => { if (live) setError("Alert settings could not load."); });
    if ("serviceWorker" in navigator) void navigator.serviceWorker.getRegistration("/")
      .then(registration => registration?.pushManager.getSubscription())
      .then(subscription => subscription ? endpointHash(subscription.endpoint) : null)
      .then(hash => { if (live) setLocalHash(hash); })
      .catch(() => { /* Enrollment remains available. */ });
    return () => { live = false; };
  }, [orgId]);

  async function save(channels: Channel[]) {
    if (!settings) return;
    setPending(true);
    setError(null);
    try {
      const result = await apiFetch<{ channels: Channel[] }>(`${endpoint}/preferences`, {
        method: "PUT", body: JSON.stringify(channels),
      });
      setSettings({ ...settings, channels: result.channels });
    } catch { setError("Alert preferences could not be saved."); }
    finally { setPending(false); }
  }

  async function enroll() {
    if (!settings?.capabilities.publicKey) return;
    setPending(true);
    setError(null);
    try {
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window))
        throw new Error("Browser push is unavailable.");
      if (await Notification.requestPermission() !== "granted") throw new Error("Browser notifications were not allowed.");
      await navigator.serviceWorker.register("/alert-worker.js", { scope: "/" });
      const registration = await navigator.serviceWorker.ready;
      const options = { userVisibleOnly: true, applicationServerKey: vapidBytes(settings.capabilities.publicKey) };
      let browserSubscription: PushSubscription;
      try { browserSubscription = await registration.pushManager.subscribe(options); }
      catch (error) {
        if (!(error instanceof DOMException) || error.name !== "InvalidStateError") throw error;
        await (await registration.pushManager.getSubscription())?.unsubscribe();
        browserSubscription = await registration.pushManager.subscribe(options);
      }
      const json = browserSubscription.toJSON();
      if (!json.keys?.p256dh || !json.keys.auth) throw new Error("Browser subscription is incomplete.");
      await apiFetch(`${endpoint}/subscription`, { method: "POST", body: JSON.stringify({
        endpoint: browserSubscription.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
      }) });
      const channels: Channel[] = [...new Set<Channel>([...settings.channels, "push"])];
      await apiFetch(`${endpoint}/preferences`, { method: "PUT", body: JSON.stringify(channels) });
      const hash = await endpointHash(browserSubscription.endpoint);
      setLocalHash(hash);
      setSettings({ ...settings, subscriptionHash: hash, channels });
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Browser enrollment failed."); }
    finally { setPending(false); }
  }

  async function revoke() {
    if (!settings) return;
    setPending(true);
    setError(null);
    try {
      await apiFetch(`${endpoint}/subscription`, { method: "DELETE" });
      await apiFetch(`${endpoint}/preferences`, { method: "PUT", body: JSON.stringify(settings.channels.filter(ch => ch !== "push")) });
      setSettings({ ...settings, subscriptionHash: null, channels: settings.channels.filter(ch => ch !== "push") });
    } catch { setError("Browser notifications could not be removed."); }
    finally { setPending(false); }
  }

  const thisBrowser = Boolean(settings?.subscriptionHash && settings.subscriptionHash === localHash);
  return <section aria-label="Alert delivery" className="rounded-2xl border border-border bg-card p-5 space-y-4">
    <div>
      <h3 className="text-lg font-semibold">Alert delivery</h3>
      <p className="text-sm text-muted-foreground">Alerts stay in your private print timeline. Choose if this account also receives a notice elsewhere.</p>
    </div>
    {settings ? <>
      <div className="space-y-3">
        {choices.map(({ channel, label, note }) => {
          const available = channel === "push" ? settings.capabilities.push : settings.capabilities.relay;
          return <label key={channel} className="flex items-start gap-3 text-sm">
            <input type="checkbox" className="mt-1 accent-primary" checked={settings.channels.includes(channel)}
              disabled={pending || !available || (channel === "push" && !thisBrowser)}
              onChange={event => void save(event.target.checked
                ? [...settings.channels, channel] : settings.channels.filter(value => value !== channel))} />
            <span><strong>{label}</strong><span className="block text-muted-foreground">{note}{!available ? " Not configured." : ""}</span></span>
          </label>;
        })}
      </div>
      {settings.capabilities.push && <Button variant="outline" disabled={pending}
        onClick={() => void (thisBrowser ? revoke() : enroll())}>
        {thisBrowser ? "Remove browser notifications" : "Enable this browser"}
      </Button>}
      {settings.subscriptionHash && !thisBrowser && <p className="text-xs text-muted-foreground">Enabling this browser replaces the previous browser enrollment.</p>}
      {settings.subscriptionHash && !thisBrowser && <Button variant="outline" disabled={pending}
        onClick={() => void revoke()}>Remove current enrollment</Button>}
      {canManage && <p className="text-xs text-muted-foreground">The server operator configures push keys and the alert relay.</p>}
    </> : <p className="text-sm text-muted-foreground">Loading alert settings…</p>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </section>;
}
