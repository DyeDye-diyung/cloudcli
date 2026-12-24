import { ArrowRight, ExternalLink, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

import { CUSTOM_FORK_UPGRADE_COMMAND, GITHUB_REPO_NAME, GITHUB_REPO_OWNER, IS_CUSTOM_FORK_BUILD } from '@/shared/constants';
import type { ReleaseInfo } from '@/shared/types';
import { IS_PLATFORM } from '@/shared/utils';

type VersionUpgradeModalProps = {
    isOpen: boolean;
    onClose: () => void;
    releaseInfo: ReleaseInfo | null;
    currentVersion: string;
    latestVersion: string | null;
    /** True when running a custom-maintained fork build whose upgrades go through the local staged script. */
    customBuild?: boolean;
    updateAvailable: boolean;
};

/** Used by the sidebar to show the installed version and GitHub release notes. */
export function VersionUpgradeModal({
    isOpen, onClose, releaseInfo, currentVersion, latestVersion, customBuild = IS_CUSTOM_FORK_BUILD, updateAvailable,
}: VersionUpgradeModalProps) {
    const { t } = useTranslation('common');
    if (!isOpen) return null;

    const hasUpdate = updateAvailable && Boolean(latestVersion);
    const isCustomMaintained = customBuild && !IS_PLATFORM;
    const targetTag = latestVersion ? `v${latestVersion.replace(/^v/, '')}` : `v${currentVersion.replace(/^v/, '')}`;
    const upgradeCommand = `${CUSTOM_FORK_UPGRADE_COMMAND} --tag ${targetTag}`;
    // A local build can be ahead of GitHub. Only show notes for the versions named here.
    const release = hasUpdate || latestVersion === currentVersion ? releaseInfo : null;
    const title = hasUpdate ? t('versionUpdate.title')
        : latestVersion === currentVersion ? t('versionUpdate.upToDate') : t('versionUpdate.currentVersion');
    // The footer links to the release, which already contains the full comparison.
    const notes = release?.body
        .replace(/^\s*\*\*Full Changelog\*\*:.*$/gim, '')
        .replace(/^\s*(?:\[[^\]]+\]\()?https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/compare\/\S+\s*$/gim, '')
        .trim();

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <button className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={onClose}
                aria-label={t('versionUpdate.ariaLabels.closeModal')} tabIndex={-1} />
            <section role="dialog" aria-modal="true" aria-label={title}
                className="relative flex max-h-[90dvh] w-full min-w-0 max-w-xl flex-col overflow-hidden rounded-xl border border-gray-200 bg-white shadow-xl dark:border-gray-700 dark:bg-gray-800">
                <div className="overflow-y-auto overscroll-contain p-5 [overflow-wrap:anywhere]">
                    <header className="flex items-start justify-between gap-2">
                        <div>
                            <h2 className="text-lg font-semibold text-gray-900 dark:text-white">{title}</h2>
                            <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-gray-600 dark:text-gray-300">
                                CloudCLI {currentVersion}
                                {isCustomMaintained && (
                                    <span className="rounded-full border border-amber-300/70 bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800 dark:border-amber-700/60 dark:bg-amber-900/30 dark:text-amber-200">
                                        {t('versionUpdate.customBuildBadge')}
                                    </span>
                                )}
                                {hasUpdate && <>
                                    <ArrowRight size={16} aria-hidden />
                                    <strong className="text-blue-600 dark:text-blue-400">{latestVersion}</strong>
                                </>}
                            </div>
                        </div>
                        <button onClick={onClose} aria-label={t('versionUpdate.buttons.close')}
                            className="-mr-2 -mt-2 rounded-lg p-2 text-gray-500 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-700">
                            <X size={20} />
                        </button>
                    </header>
                    {notes && (
                        <div className="prose prose-sm mt-4 max-w-none border-t border-gray-200 pt-4 dark:prose-invert dark:border-gray-700">
                            <ReactMarkdown remarkPlugins={[remarkGfm]} components={changelogComponents}>{notes}</ReactMarkdown>
                        </div>
                    )}
                    {hasUpdate && (isCustomMaintained ? (
                        <div className="mt-5 space-y-2 rounded-lg border border-amber-200/80 bg-amber-50/60 p-3 dark:border-amber-800/60 dark:bg-amber-950/30">
                            <p className="text-xs font-medium text-gray-900 dark:text-white">
                                {t('versionUpdate.customUpgradeTitle')}
                            </p>
                            <div className="rounded-md border border-gray-200 bg-white px-2.5 py-1.5 dark:border-gray-700 dark:bg-gray-900">
                                <code className="font-mono text-xs text-gray-800 dark:text-gray-200">
                                    {upgradeCommand}
                                </code>
                            </div>
                            <p className="text-xs text-gray-600 dark:text-gray-300">
                                {t('versionUpdate.customUpgradeHint', { repo: `${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}` })}
                            </p>
                        </div>
                    ) : (
                        <p className="mt-5 text-sm text-gray-600 dark:text-gray-300">{t('versionUpdate.serverHint')}</p>
                    ))}
                </div>
                <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-gray-200 p-3 text-sm font-medium dark:border-gray-700">
                    <button onClick={onClose} className="rounded-lg px-4 py-3 text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-700">
                        {t(hasUpdate ? 'versionUpdate.buttons.later' : 'versionUpdate.buttons.close')}
                    </button>
                    {release?.htmlUrl && (
                        <a href={release.htmlUrl} target="_blank" rel="noopener noreferrer"
                            className="flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-3 text-white hover:bg-blue-700">
                            {t('versionUpdate.viewFullRelease')} <ExternalLink size={15} aria-hidden />
                        </a>
                    )}
                </footer>
            </section>
        </div>
    );
}

const changelogComponents = {
    a: ({ href, children }: { href?: string; children?: ReactNode }) => (
        <a href={href} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline dark:text-blue-400">
            {children}
        </a>
    ),
};
