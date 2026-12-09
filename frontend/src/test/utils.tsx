import type { ReactElement, ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { vi } from 'vitest';
import type { Role } from '@shared';
import { TooltipProvider } from '@/components/ui/tooltip';
import { AuthProvider, useAuth } from '@/lib/auth';
import { StepUpProvider } from '@/lib/step-up';
import { sessionFor } from './fixtures';

export const API = '/api/v1';

/** Components that call `useSession` need the session to have loaded first (the app's route guard does this). */
export function Ready({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  return session ? <>{children}</> : null;
}

export interface MockResponse {
  status?: number;
  data?: unknown;
  error?: { code: string; message: string; details?: unknown };
}
export type Handler = (request: { url: URL; method: string; body: unknown }) => MockResponse | undefined;
/** Request handlers keyed by `METHOD /path`: a fixed answer, or a function of the request. */
export type Handlers = Record<string, MockResponse | Handler>;

export interface FetchMock {
  calls: { method: string; path: string; body: unknown }[];
  /** All calls whose path contains `fragment`. */
  callsTo: (fragment: string, method?: string) => { method: string; path: string; body: unknown }[];
}

/** Replaces `fetch` with a router of handlers. Unmatched requests fail the test loudly. */
export function mockApi(role: Role | null, handlers: Handlers): FetchMock {
  const calls: FetchMock['calls'] = [];
  const all: Handlers = {
    'GET /api/v1/auth/me': role ? { data: sessionFor(role) } : { status: 401, error: { code: 'UNAUTHENTICATED', message: 'Please sign in to continue.' } },
    // Every portal's sidebar asks for the school's name and logo.
    'GET /api/v1/schools/current/branding': { data: { displayName: null, logoUrl: null } },
    ...handlers,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input.toString(), 'http://localhost');
      const method = (init?.method ?? 'GET').toUpperCase();
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body;
      calls.push({ method, path: url.pathname + url.search, body });
      const key = `${method} ${url.pathname}`;
      const entry = all[key];
      if (!entry) throw new Error(`Unmocked request: ${key}${url.search}`);
      const res = typeof entry === 'function' ? entry({ url, method, body }) : entry;
      if (!res) throw new Error(`Handler returned nothing for ${key}`);
      const status = res.status ?? 200;
      if (status === 204) return new Response(null, { status });
      return new Response(JSON.stringify(res.error ? { error: res.error } : { data: res.data }), { status, headers: { 'Content-Type': 'application/json' } });
    }),
  );
  return { calls, callsTo: (fragment, method) => calls.filter((c) => c.path.includes(fragment) && (!method || c.method === method)) };
}

export function renderWithApp(ui: ReactElement, { route = '/' }: { route?: string } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AuthProvider>
        <StepUpProvider>
          <TooltipProvider>
            <MemoryRouter initialEntries={[route]}>{ui}</MemoryRouter>
          </TooltipProvider>
        </StepUpProvider>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

/** Open a themed dropdown (`Combobox`) and pick an option by its visible label. */
export async function pickOption(user: UserEvent, trigger: HTMLElement, label: string | RegExp) {
  await user.click(trigger);
  await user.click(await screen.findByRole('option', { name: label }));
}
