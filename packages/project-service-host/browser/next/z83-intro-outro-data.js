// #2558: the show's version and its pictures, read once for the page's project.
// Pictures need the session's own headers, so they become object URLs here.
export function createIntroOutro(access) {
  const lifetime = new AbortController(), urls = new Map();
  const request = (path, init = {}) => (access.request ?? fetch)("/authoring/projects/" + access.projectId + path, {
    credentials: "same-origin", cache: "no-store", redirect: "error",
    signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(20_000)]), ...init,
    headers: { ...access.headers, ...init.headers },
  });
  let show = null, loading;
  const image = path => {
    if (!urls.has(path)) urls.set(path, request(path).then(async response => {
      if (!response.ok) throw new Error("Picture unavailable");
      return URL.createObjectURL(await response.blob());
    }).catch(() => { urls.delete(path); return null; }));
    return urls.get(path);
  };
  return {
    /** Resolves once the show is known. A project with no show set up simply has no current version. */
    load: () => loading ??= request("/intro-outro").then(async response => {
      if (!response.ok) throw new Error("Unavailable");
      show = await response.json();
    }).catch(() => { loading = undefined; }),
    current: () => show?.versions.find(version => version.id === show.current) ?? null,
    version: id => show?.versions.find(version => version.id === id) ?? null,
    showPicture: (id, name) => image("/intro-outro/" + id + "/" + name),
    picture: id => image("/intro-picture/" + id),
    async upload(file) {
      const response = await request("/intro-picture", { method: "POST", body: file, headers: {
        "Content-Type": file.type || "application/octet-stream", "X-VERA-Image-Name": encodeURIComponent(file.name) } });
      return response.ok ? (await response.json()).picture : null;
    },
    dispose() {
      lifetime.abort();
      for (const url of urls.values()) void url.then(value => { if (value) URL.revokeObjectURL(value); });
    },
  };
}
