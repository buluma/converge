const exactHosts = new Set([
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
  "web.push.apple.com",
]);
const subdomainRoots = ["notify.windows.com", "push.apple.com"];
const dnsHostname = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]+$/;

export function isAllowedPushEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== "string" || !/^https:\/\/[^/@\\?#\s]+(?:[/?#]|$)/i.test(endpoint)) {
    return false;
  }

  try {
    const { protocol, username, password, port, hostname } = new URL(endpoint);
    return protocol === "https:" && !username && !password && !port &&
      dnsHostname.test(hostname) &&
      (exactHosts.has(hostname) || subdomainRoots.some((root) => hostname.endsWith(`.${root}`)));
  } catch {
    return false;
  }
}
