import {defineCloudflareConfig} from '@opennextjs/cloudflare';

const config=defineCloudflareConfig();
config.buildCommand='npm run cloudflare:next-build';
export default config;
