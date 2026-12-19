import { useEffect, useState } from "react";

interface HealthPayload {
  status: string;
  app: string;
  environment: string;
  whatsapp_mode: string;
  database: {
    connected: boolean;
    dialect: string;
    supabase_pooler: boolean;
  };
  supabase_sdk_configured: boolean;
}

export default function App() {
  const [health, setHealth] = useState<HealthPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/health")
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<HealthPayload>;
      })
      .then(setHealth)
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : "Backend offline");
      });
  }, []);

  return (
    <main className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-6">
      <div className="max-w-xl w-full rounded-2xl border border-slate-800 bg-slate-900/80 p-6 shadow-xl">
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-emerald-400">
              Gramik Agri-Input Trading
            </p>
            <h1 className="mt-1 text-xl font-bold">
              WhatsApp Price Clusters Stack Check
            </h1>
          </div>
          <span className="rounded-full bg-emerald-500/15 px-3 py-1 text-xs font-medium text-emerald-300 border border-emerald-500/30">
            Tech Stack Ready
          </span>
        </div>

        <div className="mt-5 rounded-xl border border-slate-800 bg-slate-950/70 p-4 text-sm">
          {health ? (
            <dl className="grid grid-cols-2 gap-3">
              <div>
                <dt className="text-slate-400">API Status</dt>
                <dd className="font-mono text-emerald-400">{health.status}</dd>
              </div>
              <div>
                <dt className="text-slate-400">DB Dialect</dt>
                <dd className="font-mono text-slate-100">{health.database.dialect}</dd>
              </div>
              <div>
                <dt className="text-slate-400">WhatsApp Mode</dt>
                <dd className="font-mono text-slate-100">{health.whatsapp_mode}</dd>
              </div>
              <div>
                <dt className="text-slate-400">Supabase Pooler</dt>
                <dd className="font-mono text-slate-100">
                  {String(health.database.supabase_pooler)}
                </dd>
              </div>
            </dl>
          ) : (
            <p className="text-slate-400">
              {error
                ? `Backend check skipped/offline (${error}). Run uvicorn app.main:app to connect.`
                : "Checking /api/health..."}
            </p>
          )}
        </div>
      </div>
    </main>
  );
}
