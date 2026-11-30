export const STREAM_LEASE_MS=45000;
export const STREAM_LEASE_HEARTBEAT_MS=15000;
export const validStreamLease=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
export function parseStreamLeaseRequest(raw){
  const match=/^\s*\{\s*"lease_id"\s*:\s*"([a-f0-9-]+)"\s*\}\s*$/.exec(raw);
  if(!match||!validStreamLease(match[1]))throw new RangeError('Use a valid stream lease request.');
  return match[1];
}
