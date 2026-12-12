export function fakeKV(initial: Record<string, string> = {}) {
  const _map = new Map(Object.entries(initial));
  return {
    _map,
    async get(key: string) {
      return _map.get(key) ?? null;
    },
    async put(key: string, value: string) {
      _map.set(key, value);
    },
    async delete(key: string) {
      _map.delete(key);
    },
    async list(options?: { prefix?: string }) {
      const keys = Array.from(_map.keys())
        .filter(k => !options?.prefix || k.startsWith(options.prefix))
        .map(name => ({ name, expiration: undefined, metadata: undefined }));
      return { keys, list_complete: true, cursor: '' };
    },
  };
}
