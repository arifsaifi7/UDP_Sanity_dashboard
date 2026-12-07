import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import api from '../lib/api';
import type { DbConnection } from '../lib/types';

const REPUSH_DB_KEY = 'udp_repush_db';

interface Ctx {
  connections: DbConnection[];
  active: DbConnection | null;
  reload: () => Promise<void>;
  setActive: (id: string) => Promise<void>;
  repushId: string;
  repushConnection: DbConnection | null;
  setRepushId: (id: string) => void;
}

const ConnectionCtx = createContext<Ctx | undefined>(undefined);

export const ConnectionProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [connections, setConnections] = useState<DbConnection[]>([]);
  const [active, setActiveState] = useState<DbConnection | null>(null);
  const [repushId, setRepushIdState] = useState(() => localStorage.getItem(REPUSH_DB_KEY) || '');

  const reload = useCallback(async () => {
    try {
      const r = await api.get<DbConnection[]>('/connections');
      setConnections(r.data);
      const act = r.data.find((c) => c.is_active) || null;
      setActiveState(act);
    } catch {
      setConnections([]);
      setActiveState(null);
    }
  }, []);

  useEffect(() => {
    if (localStorage.getItem('udp_token')) reload();
  }, [reload]);

  const setActive = async (id: string) => {
    await api.post(`/connections/${id}/activate`);
    await reload();
  };

  const setRepushId = (id: string) => {
    localStorage.setItem(REPUSH_DB_KEY, id);
    setRepushIdState(id);
  };

  const repushConnection = connections.find((item) => item.id === repushId) || null;

  return (
    <ConnectionCtx.Provider value={{ connections, active, reload, setActive, repushId, repushConnection, setRepushId }}>
      {children}
    </ConnectionCtx.Provider>
  );
};

export function useConnections() {
  const ctx = useContext(ConnectionCtx);
  if (!ctx) throw new Error('useConnections must be within ConnectionProvider');
  return ctx;
}
