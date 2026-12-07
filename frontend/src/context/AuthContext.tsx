import React, { createContext, useContext, useEffect, useState } from 'react';
import api from '../lib/api';
import type { User } from '../lib/types';

interface AuthContextValue {
  user: User | null;
  token: string | null;
  login: (username: string, password: string) => Promise<User>;
  logout: () => void;
  applySession: (user: User, token?: string) => void;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(() => {
    const raw = localStorage.getItem('udp_user');
    return raw ? JSON.parse(raw) : null;
  });
  const [token, setToken] = useState<string | null>(() => localStorage.getItem('udp_token'));

  const applySession = (next: User, nextToken?: string) => {
    if (nextToken) {
      localStorage.setItem('udp_token', nextToken);
      setToken(nextToken);
    }
    localStorage.setItem('udp_user', JSON.stringify(next));
    setUser(next);
  };

  const logout = () => {
    localStorage.removeItem('udp_token');
    localStorage.removeItem('udp_user');
    setUser(null);
    setToken(null);
  };

  useEffect(() => {
    if (!token) return;
    api
      .get('/auth/me')
      .then((r) => applySession(r.data.user))
      .catch((err) => {
        if (err?.response?.status === 401) logout();
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const login = async (username: string, password: string) => {
    const r = await api.post('/auth/login', { username, password });
    applySession(r.data.user, r.data.token);
    return r.data.user as User;
  };

  return (
    <AuthContext.Provider value={{ user, token, login, logout, applySession }}>{children}</AuthContext.Provider>
  );
};

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be within AuthProvider');
  return ctx;
}
