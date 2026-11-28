import {validateDisplayName, validateInvite, validateLogin, validatePassword} from './protocol.ts';

export const requirements = {
    login: '登录名须为 3–32 个 ASCII 字符，以英文字母开头，仅含英文字母、数字、下划线或连字符；不区分大小写。',
    display_name: '显示名称须为 1–128 个 UTF-8 字节，不含控制字符。',
    password: '密码须为 8–64 位，仅含英文字母、数字及 .:@$!%*#_-~?&^。',
    invite_token: '请输入完整邀请码：anof_invite_ 前缀和 43 位规范 Base64URL 内容。',
} as const;

export interface Registration {
    login: string;
    display_name: string;
    password: string;
    invite_token: string
}

export function registrationErrors(values: Registration): string[] {
    const errors: string[] = [];
    for (const [key, validate] of [['login', validateLogin], ['display_name', validateDisplayName], ['password', validatePassword], ['invite_token', validateInvite]] as const) {
        try {
            validate(values[key]);
        } catch {
            errors.push(requirements[key]);
        }
    }
    return errors;
}
