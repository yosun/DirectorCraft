/**
 * One `ObjectService` made of several: each route is served by the first service that offers it, keys are listed once, and the picture
 * checker and fixers come from the first service that has them. Pure composition: calls nothing itself.
 */
import type { ObjectService } from './service';

export function combineObjectServices(...services: readonly ObjectService[]): ObjectService {
  const first = services[0];
  if (!first) throw new Error('combineObjectServices needs at least one service');
  // Read on every access: a service may change what it offers (the hosted one switches on once its server answers).
  const owner = () => {
    const m = new Map<string, ObjectService>();
    for (const s of services) for (const r of s.routes) if (!m.has(r.route)) m.set(r.route, s);
    return m;
  };
  const checking = () => services.find((s) => s.checker && s.checkPicture);
  const fixing = () => services.find((s) => s.fixers?.length && s.fixPicture);
  const route = (id: string): ObjectService => {
    const s = owner().get(id);
    if (!s) throw new Error('This kind of object is not offered here.');
    return s;
  };
  return {
    get sourceLabel() {
      return first.sourceLabel;
    },
    get notice() {
      return services.map((s) => s.notice).find((n) => !!n);
    },
    get routes() {
      const m = owner();
      return services.flatMap((s) => s.routes.filter((r) => m.get(r.route) === s));
    },
    get keys() {
      return services.flatMap((s) => s.keys).filter((k, i, all) => all.findIndex((x) => x.id === k.id) === i);
    },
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
    get checker() {
      return checking()?.checker ?? null;
    },
    checkPicture: (o) => {
      const s = checking();
      return s?.checkPicture ? s.checkPicture(o) : Promise.reject(new Error('No picture checker is set up.'));
    },
    get fixers() {
      return fixing()?.fixers ?? [];
    },
    fixPicture: (o) => {
      const s = fixing();
      return s?.fixPicture ? s.fixPicture(o) : Promise.reject(new Error('No fixer is set up.'));
    },
    generate: (req) => route(req.route).generate(req),
  };
}
