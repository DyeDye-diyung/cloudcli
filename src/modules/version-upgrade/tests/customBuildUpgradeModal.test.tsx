import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

import { VersionUpgradeModal } from '@/modules/version-upgrade/VersionUpgradeModal';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
    i18n: { language: 'zh-CN' },
  }),
}));

describe('VersionUpgradeModal custom fork build safeguards', () => {
  it('shows custom build badge and local staged upgrade command without offering web installation', () => {
    render(
      <VersionUpgradeModal
        isOpen
        onClose={() => undefined}
        releaseInfo={{
          title: 'v2.37.1',
          body: 'Upstream release notes',
          htmlUrl: 'https://github.com/iazrael/cloudcli/releases/tag/v2.37.1',
          publishedAt: '2026-12-23T00:00:00Z',
        }}
        currentVersion="2.36.0"
        latestVersion="2.37.1"
        customBuild
        updateAvailable
      />,
    );

    expect(screen.getByText('versionUpdate.customBuildBadge')).toBeTruthy();
    expect(screen.getByText('versionUpdate.customUpgradeTitle')).toBeTruthy();
    expect(screen.getByText('bash deploy/upgrade-fork.sh --tag v2.37.1')).toBeTruthy();
    expect(screen.queryByText(/npm install|git checkout|updateNow/)).toBeNull();
  });

  it('shows read-only server upgrade hint without web installation when customBuild is false', () => {
    render(
      <VersionUpgradeModal
        isOpen
        onClose={() => undefined}
        releaseInfo={null}
        currentVersion="2.36.0"
        latestVersion="2.37.1"
        customBuild={false}
        updateAvailable
      />,
    );

    expect(screen.getByText('versionUpdate.serverHint')).toBeTruthy();
    expect(screen.queryByText('versionUpdate.customBuildBadge')).toBeNull();
    expect(screen.queryByText(/npm install|git checkout|updateNow/)).toBeNull();
  });
});
