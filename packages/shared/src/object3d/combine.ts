/**
 * One `ObjectService` made of several: each route is served by the first service that offers it, keys are listed once, and the picture
 * checker and fixers come from the first service that has them. Pure composition: calls nothing itself.
 */
import type { ObjectService } from './service';

export function combineObjectServices(...services: readonly ObjectService[]): ObjectService {
  const first = services[0];
  if (!first) throw new Error('combineObjectServices needs at least one service');
  const owner = new Map<string, ObjectService>();
  for (const s of services) for (const r of s.routes) if (!owner.has(r.route)) owner.set(r.route, s);
  const routes = services.flatMap((s) => s.routes.filter((r) => owner.get(r.route) === s));
  const keys = services.flatMap((s) => s.keys).filter((k, i, all) => all.findIndex((x) => x.id === k.id) === i);
  const checking = services.find((s) => s.checker && s.checkPicture);
  const fixing = services.find((s) => s.fixers?.length && s.fixPicture);
  const route = (id: string): ObjectService => {
    const s = owner.get(id);
    if (!s) throw new Error('This kind of object is not offered here.');
    return s;
  };
  return {
    sourceLabel: first.sourceLabel,
    routes,
    keys,
    store: first.store,
    subscribe(fn) {
      const offs = services.map((s) => s.subscribe(fn));
      return () => offs.forEach((o) => o());
    },
    async blockedReason() {
      const all = await Promise.all(services.map((s) => s.blockedReason()));
      return all.find((r) => r !== null) ?? null;
    },
    drawPicture: (req) => {
      const s = route(req.route);
      if (!s.drawPicture) return Promise.reject(new Error('This kind of object starts from your own picture.'));
      return s.drawPicture(req);
    },
    checker: checking?.checker ?? null,
    ...(checking?.checkPicture ? { checkPicture: checking.checkPicture.bind(checking) } : {}),
    fixers: fixing?.fixers ?? [],
    ...(fixing?.fixPicture ? { fixPicture: fixing.fixPicture.bind(fixing) } : {}),
    generate: (req) => route(req.route).generate(req),
  };
}
