export async function invokeNeteaseAPI(api, funcName, args) {
    if (typeof api[funcName] !== 'function') {
        throw new Error(`NeteaseAPI[${funcName}] not found`);
    }
    try {
        return await api[funcName](...args);
    } catch (error) {
        // SDK 可能以 { status, body } 拒绝请求，只传递错误信息，不转发 Cookie 等字段。
        const code = error?.body?.code ?? error?.status;
        const message = [error?.body?.message, error?.body?.msg, error?.message]
            .find(value => typeof value === 'string' && value.trim());
        return {
            error: true,
            code: typeof code === 'number' || typeof code === 'string' ? code : undefined,
            message: message ?? '网易云请求失败',
        };
    }
}
