import { defineString } from 'firebase-functions/params';

export const siteOrigin = defineString('SITE_ORIGIN', { default: 'https://admiterepoli.com' });
