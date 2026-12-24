window.CrmCollections = {
  url(endpoint, filters) {
    const [path, query] = endpoint.split("?");
    const params = new URLSearchParams(query);
    params.set("ordering", "crm");
    for (const [key, values] of Object.entries(filters)) {
      for (const value of [].concat(values)) {
        if (value != null && String(value).trim()) params.append(key, String(value).trim());
      }
    }
    return path + "?" + params.toString();
  },
  merge(previous, rows) {
    const byId = new Map();
    for (const row of [...previous, ...rows]) if (row.id) byId.set(String(row.id), row);
    return [...byId.values()];
  },
  storage: {
    getItem(key) { try { return window.localStorage.getItem(key); } catch { return null; } },
    setItem(key, value) { try { window.localStorage.setItem(key, value); } catch {} },
    removeItem(key) { try { window.localStorage.removeItem(key); } catch {} }
  }
};
