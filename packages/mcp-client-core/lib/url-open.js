/**
 * Open a URL in the operating system default browser. The URL is passed as one
 * argv entry to the platform opener (never through a shell), so server
 * controlled text cannot inject shell syntax.
 */
import { spawn } from 'node:child_process';
import { describeError } from './errors.js';
function commandFor(url) {
    switch (process.platform) {
        case 'darwin':
            return { command: 'open', args: [url] };
        case 'win32':
            return { command: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', url] };
        case 'linux':
            return { command: 'xdg-open', args: [url] };
        default:
            throw new Error(`opening a URL is not supported on platform ${process.platform}`);
    }
}
/**
 * Ask the host OS to open an already validated https URL in its default
 * browser. Resolves once the opener process has spawned; a later browser
 * failure is outside this call's control.
 */
export async function openExternalUrl(url) {
    const { command, args } = commandFor(url);
    await new Promise((resolve, reject) => {
        let settled = false;
        const child = spawn(command, args, {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
        });
        child.once('error', (error) => {
            if (settled)
                return;
            settled = true;
            reject(new Error(`could not open the default browser: ${describeError(error)}`, { cause: error }));
        });
        child.once('spawn', () => {
            if (settled)
                return;
            settled = true;
            child.unref();
            resolve();
        });
    });
}
