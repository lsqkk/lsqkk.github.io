import { account } from './active-account.mjs';
import { mountOjHeaderAccount } from './account.mjs';

const host = document.getElementById('oj-header-account');
if (host) mountOjHeaderAccount(host, account);
