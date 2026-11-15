import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { api as forge } from '@electron-forge/core';
import { build, Platform, Arch } from 'electron-builder';

const projectDir = fileURLToPath(new URL('..', import.meta.url));

async function makeDistributables() {
    if (process.platform !== 'win32') {
        await forge.make({ dir: projectDir, interactive: false });
        return;
    }

    // 复用 Forge 的资源过滤与依赖裁剪，再由 NSIS 生成安装程序。
    const packageDir = path.join(projectDir, 'release', 'nsis-package');
    await forge.package({
        dir: projectDir,
        interactive: false,
        platform: 'win32',
        arch: process.arch,
        outDir: packageDir,
    });

    await build({
        projectDir,
        prepackaged: path.join(packageDir, `Yumuzk-win32-${process.arch}`),
        targets: Platform.WINDOWS.createTarget('nsis', Arch[process.arch]),
        publish: 'never',
        config: {
            appId: 'top.isyuah.dev',
            productName: 'Yumuzk',
            directories: {
                output: path.join(projectDir, 'release', 'make', 'nsis'),
            },
            win: {
                executableName: 'Yumuzk',
                icon: path.join(projectDir, 'logo.ico'),
            },
            nsis: {
                oneClick: false,
                allowToChangeInstallationDirectory: true,
                installerIcon: path.join(projectDir, 'logo.ico'),
                uninstallerIcon: path.join(projectDir, 'logo.ico'),
                shortcutName: 'Yumuzk',
                deleteAppDataOnUninstall: false,
                runAfterFinish: false,
                artifactName: '${productName}-${version}-${arch}-Setup.${ext}',
            },
            protocols: [{ name: 'Yumuzk URL', schemes: ['yumuzk'] }],
        },
    });
}

await makeDistributables();
