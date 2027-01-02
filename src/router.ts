const routes = [
    'login', 'register', 'account', 'password', 'sessions', 'security', 'capacity', 'shares', 'transfers', 'upload',
    'private/files', 'private/trash', 'public/files', 'public/trash',
    'admin/users', 'admin/invites', 'admin/resources', 'admin/audit',
] as const;

export type Route = typeof routes[number];

export function parseRoute(hash: string): Route | null {
    if (hash === '' || hash === '#') return 'account';
    return routes.find(route => hash === '#/' + route) ?? null;
}

export function navigate(route: Route): void {
    if (location.hash !== '#/' + route) location.hash = '#/' + route;
}

export function driveSection(route: string | null) {
    switch (route) {
        case 'private/files':
            return {kind: 'private', trash: false} as const;
        case 'public/files':
            return {kind: 'public', trash: false} as const;
        case 'private/trash':
            return {kind: 'private', trash: true} as const;
        case 'public/trash':
            return {kind: 'public', trash: true} as const;
        default:
            return null;
    }
}

export function adminSection(route: string | null) {
    switch (route) {
        case 'admin/users':
            return 'users';
        case 'admin/invites':
            return 'invites';
        case 'admin/audit':
            return 'audit';
        case 'admin/resources':
            return 'resources';
        default:
            return null;
    }
}
