import type {ApiClient} from '../api/client.ts';
import {cookieLogin, currentUser, empty, updatedUser, user} from './protocol.ts';

import {requestDeletion} from './deletion.ts';
import type {CurrentUser} from './protocol.ts';

export class AuthApi {
    private readonly client: ApiClient;

    constructor(client: ApiClient) {
        this.client = client;
    }

    me() {
        return this.client.request('/api/v1/users/me', {
            status: 200,
            decode: currentUser,
            identity: false,
            identityCheck: true
        });
    }

    login(login: string, password: string) {
        return this.client.request('/api/v1/auth/sessions', {
            method: 'POST', status: 201,
            body: {login, password, credential_mode: 'cookie'}, decode: cookieLogin, identity: false
        });
    }

    register(login: string, displayName: string, password: string, invite: string) {
        return this.client.request('/api/v1/auth/register', {
            method: 'POST',
            status: 201,
            body: {login, display_name: displayName, password, invite_token: invite, credential_mode: 'cookie'},
            decode: user,
            identity: false
        });
    }

    logout() {
        return this.client.request('/api/v1/auth/session', {
            method: 'DELETE',
            status: 204,
            decode: empty,
            identity: false
        });
    }

    deleteAccount(before: CurrentUser, password: string) {
        return requestDeletion(this.client, '/api/v1/users/me/deletion', before, before.etag, password);
    }

    updateName(name: string, etag: string) {
        return this.client.request('/api/v1/users/me', {
            method: 'PATCH', status: 200, etag,
            body: {display_name: name}, decode: updatedUser
        });
    }

    changePassword(current: string, next: string, etag: string) {
        return this.client.request('/api/v1/users/me/password', {
            method: 'POST', status: 204, etag,
            body: {current_password: current, new_password: next}, decode: empty, identity: false
        });
    }
}
