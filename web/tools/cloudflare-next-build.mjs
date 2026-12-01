import {spawnSync} from 'node:child_process';

const result=spawnSync(process.execPath,['node_modules/next/dist/bin/next','build','--webpack'],{
  stdio:'inherit',env:{...process.env,PREDICTIR_HOSTING:'cloudflare'},
});
process.exitCode=result.status??1;
