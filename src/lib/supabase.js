import { createClient } from "@supabase/supabase-js";

const env = typeof import.meta !== "undefined" && import.meta.env ? import.meta.env : {};
const supabaseUrl = String(env.VITE_SUPABASE_URL || "").trim();
const supabaseKey = String(env.VITE_SUPABASE_ANON_KEY || "").trim();

export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseKey);

function createSupabaseStub() {
  const notConfiguredError = new Error("Supabase is not configured.");
  const failResult = { data: null, error: notConfiguredError };

  const makeQueryBuilder = () => {
    const builder = {
      select: () => builder,
      order: () => builder,
      limit: () => builder,
      range: () => builder,
      eq: () => builder,
      neq: () => builder,
      in: () => builder,
      insert: () => builder,
      update: () => builder,
      delete: () => builder,
      single: () => Promise.resolve(failResult),
      maybeSingle: () => Promise.resolve(failResult),
      then: (onFulfilled, onRejected) => Promise.resolve(failResult).then(onFulfilled, onRejected),
    };
    return builder;
  };

  return {
    from: () => makeQueryBuilder(),
    rpc: () => Promise.resolve(failResult),
    functions: {
      invoke: () => Promise.resolve(failResult),
    },
  };
}

if (!isSupabaseConfigured) {
  console.warn("Supabase environment variables are missing; running with offline/fallback mode.");
}

export const supabase = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseKey)
  : createSupabaseStub();
