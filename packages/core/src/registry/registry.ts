import type {
  AdapterRegistration,
  CheckContext,
  CapabilityRegistration,
  DomainRegistration,
  EntityArchetypeRegistration,
  ObservationKindRegistration,
  RelationshipRegistration,
  RendererRegistration,
  ResourceRegistration,
  TargetTypeRegistration,
  WidgetRegistration,
  DomainEventRegistration,
} from './types';

/** Compiled, validated view over one or more DomainRegistrations. */
export class Registry {
  readonly registrations: readonly DomainRegistration[];
  readonly capabilities = new Map<string, CapabilityRegistration>();
  readonly targetTypes = new Map<string, TargetTypeRegistration>();
  readonly archetypes = new Map<string, EntityArchetypeRegistration>();
  readonly relationships = new Map<string, RelationshipRegistration>();
  readonly resources = new Map<string, ResourceRegistration>();
  readonly adapters = new Map<string, AdapterRegistration>();
  readonly observationKinds = new Map<string, ObservationKindRegistration>();
  readonly widgets = new Map<string, WidgetRegistration>();
  readonly renderers = new Map<string, RendererRegistration>();
  readonly domainEvents = new Map<string, DomainEventRegistration>();
  readonly byDomain = new Map<string, DomainRegistration>();

  constructor(regs: readonly DomainRegistration[]) {
    this.registrations = regs;
    for (const r of regs) {
      if (this.byDomain.has(r.domain)) throw new Error(`duplicate domain "${r.domain}"`);
      this.byDomain.set(r.domain, r);
      const k = (id: string) => `${r.domain}/${id}`;
      for (const t of r.targetTypes ?? []) put(this.targetTypes, k(t.id), t, 'target type');
      for (const a of r.archetypes ?? []) put(this.archetypes, k(a.id), a, 'archetype');
      for (const c of r.capabilities ?? []) put(this.capabilities, k(c.id), c as unknown as CapabilityRegistration, 'capability');
      for (const x of r.relationships ?? []) put(this.relationships, k(x.type), x, 'relationship');
      for (const x of r.resources ?? []) put(this.resources, k(x.id), x, 'resource');
      for (const x of r.adapters ?? []) put(this.adapters, k(x.id), x, 'adapter');
      for (const x of r.observations ?? []) put(this.observationKinds, k(x.kind), x, 'observation kind');
      for (const x of r.widgets ?? []) put(this.widgets, k(x.id), x, 'widget');
      for (const x of r.renderers ?? []) put(this.renderers, k(x.id), x, 'renderer');
      for (const x of r.domainEvents ?? []) put(this.domainEvents, k(x.type), x, 'domain event');
    }
    // cross-reference checks
    for (const r of regs) {
      for (const a of r.archetypes ?? [])
        if (a.createCapability && !this.capabilities.has(`${r.domain}/${a.createCapability}`))
          throw new Error(`archetype ${r.domain}/${a.id}: createCapability "${a.createCapability}" is not registered`);
      for (const c of r.capabilities ?? []) {
        const cap = c as unknown as CapabilityRegistration;
        for (const t of cap.acceptedTargets ?? [])
          if (!this.targetTypes.has(`${r.domain}/${t}`))
            throw new Error(`capability ${r.domain}/${c.id}: accepts unregistered target type "${t}"`);
        if (cap.undoable === false && cap.undo) throw new Error(`capability ${r.domain}/${c.id}: declares undoable:false and registers undo`);
      }
    }
    for (const r of regs) {
      const e = r.engine;
      if (!e) continue;
      if (!this.capabilities.has(`${r.domain}/${e.sync}`)) throw new Error(`domain ${r.domain}: engine.sync capability "${e.sync}" is not registered`);
      if (e.snapshot !== undefined && !this.capabilities.has(`${r.domain}/${e.snapshot}`)) throw new Error(`domain ${r.domain}: engine.snapshot capability "${e.snapshot}" is not registered`);
      if (e.snapshot === e.sync) throw new Error(`domain ${r.domain}: engine.sync and engine.snapshot must be different capabilities`);
    }
    // createCapability -> archetype, so the dispatcher can find the prerequisites of what a command creates
    for (const r of regs)
      for (const a of r.archetypes ?? [])
        if (a.createCapability && a.prerequisites?.length) {
          const key = `${r.domain}/${a.createCapability}`;
          this.createdBy.set(key, [...(this.createdBy.get(key) ?? []), a]);
        }
  }

  /** Archetypes (with prerequisites) created by a capability, keyed `domain/capability`. */
  private readonly createdBy = new Map<string, EntityArchetypeRegistration[]>();

  /**
   * First unmet prerequisite of an archetype, as a plain-words sentence, or null when the archetype may be created.
   * The dispatcher runs the same check for the archetype's `createCapability`; a build menu calls this to grey a button with the reason.
   */
  unmetPrerequisite(domain: string, archetypeId: string, ctx: CheckContext): string | null {
    for (const pre of this.archetype(domain, archetypeId)?.prerequisites ?? []) {
      const r = pre.check(ctx);
      if (typeof r === 'string') return r;
    }
    return null;
  }

  /** Prerequisite lists of the archetypes a capability creates (empty for most capabilities). */
  createdArchetypes(domain: string, capabilityId: string): readonly EntityArchetypeRegistration[] {
    return this.createdBy.get(`${domain}/${capabilityId}`) ?? [];
  }

  capability(domain: string, id: string) {
    return this.capabilities.get(`${domain}/${id}`);
  }
  targetType(domain: string, id: string) {
    return this.targetTypes.get(`${domain}/${id}`);
  }
  archetype(domain: string, id: string) {
    return this.archetypes.get(`${domain}/${id}`);
  }
  relationship(domain: string, type: string) {
    return this.relationships.get(`${domain}/${type}`);
  }
  adapter(domain: string, id: string) {
    return this.adapters.get(`${domain}/${id}`);
  }
  observationKind(domain: string, kind: string) {
    return this.observationKinds.get(`${domain}/${kind}`);
  }
  domainEvent(domain: string, type: string) {
    return this.domainEvents.get(`${domain}/${type}`);
  }
  /** Adapter ids across all domains (verified observation sources). */
  isVerifiedSource(source: string): boolean {
    for (const r of this.registrations) if ((r.adapters ?? []).some((a) => a.id === source)) return true;
    return false;
  }
  /** Searchable palette: archetypes that have a creation capability. Case-insensitive match on name, id and keywords. */
  searchArchetypes(query: string, domain?: string): { domain: string; archetype: EntityArchetypeRegistration }[] {
    const q = query.trim().toLowerCase();
    const out: { domain: string; archetype: EntityArchetypeRegistration }[] = [];
    for (const r of this.registrations) {
      if (domain && r.domain !== domain) continue;
      for (const a of r.archetypes ?? []) {
        if (!a.createCapability) continue;
        const hay = [a.name, a.id, ...(a.keywords ?? [])].join(' ').toLowerCase();
        if (!q || hay.includes(q)) out.push({ domain: r.domain, archetype: a });
      }
    }
    return out;
  }
}

function put<T>(m: Map<string, T>, key: string, v: T, what: string) {
  if (m.has(key)) throw new Error(`duplicate ${what} "${key}"`);
  m.set(key, v);
}
