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
  it('shows custom build badge, reusable local upgrade command, and hides Update Now when customBuild is true', () => {
    render(
      <VersionUpgradeModal
        isOpen
        onClose={() => undefined}
        releaseInfo={{
          title: 'v2.33.0',
          body: 'Upstream release notes',
          htmlUrl: 'https://github.com/iazrael/cloudcli/releases/tag/v2.33.0',
          publishedAt: '2026-12-16T00:00:00Z',
        }}
        currentVersion="2.32.0"
        latestVersion="2.33.0"
        installMode="npm"
        customBuild
        updateAvailable
      />,
    );

    expect(screen.getByText('versionUpdate.customBuildBadge')).toBeTruthy();
    expect(screen.getByText('versionUpdate.customUpgradeTitle')).toBeTruthy();
    expect(screen.getByText('bash deploy/upgrade-fork.sh --tag v2.33.0')).toBeTruthy();
    expect(screen.queryByText('versionUpdate.buttons.updateNow')).toBeNull();
    expect(screen.queryByText('npm install -g @cloudcli-ai/cloudcli@latest')).toBeNull();
  });

  it('preserves standard Update Now button when customBuild is explicitly false', () => {
    render(
      <VersionUpgradeModal
        isOpen
        onClose={() => undefined}
        releaseInfo={null}
        currentVersion="2.32.0"
        latestVersion="2.33.0"
        installMode="npm"
        customBuild={false}
        updateAvailable
      />,
    );

    expect(screen.getByText('versionUpdate.buttons.updateNow')).toBeTruthy();
  });
});
