import { useState, type FormEvent } from "react";
import { LogIn } from "lucide-react";
import { Button, Card, Field, Input } from "@enmesh/ui";
import { api } from "../lib/api.js";

interface Props {
  trustedProxyHeaders: boolean;
  onSignedIn: () => void;
}

export function AuthScreen({ trustedProxyHeaders, onSignedIn }: Props) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await api.signInEmail(email, password);
      onSignedIn();
    } catch (err) {
      setError((err as Error).message || "Invalid email or password");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-background text-foreground flex items-center justify-center p-6">
      <Card className="w-full max-w-sm p-7 flex flex-col gap-6">
        <div className="flex items-center gap-3">
          <img src="/favicon.svg" alt="" width={36} height={36} className="size-9 rounded-lg" />
          <div>
            <h1 className="text-lg font-semibold tracking-tight">Sign in to Enmesh</h1>
            <p className="text-xs text-muted-foreground">Self-Hosted 3D Parts Hub</p>
          </div>
        </div>

        {trustedProxyHeaders && (
          <div className="rounded-lg border border-primary/30 bg-primary/10 p-3 text-xs text-foreground">
            Reverse-proxy SSO headers are enabled on this instance. Authenticate via your identity
            proxy or use local credentials below.
          </div>
        )}

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <Field label="Email" htmlFor="login-email">
            <Input
              id="login-email"
              type="email"
              required
              autoComplete="email"
              spellCheck={false}
              placeholder="you@enmesh.app…"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </Field>
          <Field label="Password" htmlFor="login-password">
            <Input
              id="login-password"
              type="password"
              required
              autoComplete="current-password"
              placeholder="••••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </Field>

          {error && (
            <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </div>
          )}

          <Button type="submit" className="w-full" disabled={loading}>
            <LogIn className="size-4" aria-hidden="true" />
            {loading ? "Signing in…" : "Sign In"}
          </Button>
        </form>
      </Card>
    </div>
  );
}
