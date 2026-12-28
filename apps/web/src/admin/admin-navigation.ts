import type { AdminProfile, AdminScope } from './admin-api';

export type AdminSection =
  | 'overview'
  | 'ai'
  | 'publications'
  | 'knowledge'
  | 'accounts'
  | 'organizations'
  | 'security'
  | 'confirmations'
  | 'operations'
  | 'audit'
  | 'logs';

export interface AdminNavigationItem {
  readonly id: AdminSection;
  readonly label: string;
  readonly href: string;
}

// Keep the route slug equal to the section id except for existing public URLs.
// This table is part of the portal's initial navigation even outside the admin UI.
function sectionRoute(id: AdminSection, label: string, slug: string = id) {
  return { id, label, path: slug ? '/admin/' + slug : '/admin' };
}
const ADMIN_SECTIONS = [
  sectionRoute('overview', 'Обзор', ''),
  sectionRoute('ai', 'ИИ'),
  sectionRoute('knowledge', 'Знания'),
  sectionRoute('publications', 'Публикации'),
  sectionRoute('accounts', 'Пользователи', 'users'),
  sectionRoute('organizations', 'Организации'),
  sectionRoute('security', 'Безопасность'),
  sectionRoute('confirmations', 'Подтверждения'),
  sectionRoute('operations', 'Система', 'system'),
  sectionRoute('logs', 'Логи'),
  sectionRoute('audit', 'История', 'history'),
];

export const ADMIN_HREF = '/#/admin';

function normalizedPath(location: { readonly hash: string }): string {
  const path = location.hash.replace(/^#/, '').split('?')[0]?.replace(/\/+$/, '') ?? '';
  return path || '/';
}

export function adminHref(section: AdminSection): string {
  const path = ADMIN_SECTIONS.find((entry) => entry.id === section)?.path ?? '/admin';
  return `/#${path}`;
}

export function adminSectionLabel(section: AdminSection): string {
  return ADMIN_SECTIONS.find((entry) => entry.id === section)?.label ?? 'Обзор';
}

export function adminSectionFromLocation(location: { readonly hash: string }): AdminSection | null {
  const path = normalizedPath(location);
  if (path === '/admin/integrations') return 'confirmations';
  return ADMIN_SECTIONS.find((entry) => entry.path === path)?.id ?? null;
}

export function isAdminLocation(location: { readonly hash: string }): boolean {
  return adminSectionFromLocation(location) !== null;
}

export function scopeSupportsAdminSection(scope: AdminScope, section: AdminSection): boolean {
  if (section === 'overview') return true;
  if (section === 'ai' || section === 'publications' || section === 'knowledge') {
    return scope.kind === 'platform' && scope.role === 'platform_admin';
  }
  if (
    section === 'accounts' ||
    section === 'organizations' ||
    section === 'security' ||
    section === 'audit'
  ) {
    return scope.permissions.includes(`administration.${section}.read`);
  }
  return scope.kind === 'platform' && scope.permissions.includes('administration.operations.read');
}

export function adminNavigationItems(profile: AdminProfile): readonly AdminNavigationItem[] {
  return ADMIN_SECTIONS.filter((entry) =>
    profile.scopes.some((scope) => scopeSupportsAdminSection(scope, entry.id)),
  ).map((entry) => ({
    id: entry.id,
    label: entry.label,
    href: `/#${entry.path}`,
  }));
}
