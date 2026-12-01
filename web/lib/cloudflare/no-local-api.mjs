const unavailable=()=>Response.json({error:'The data service is not configured.'},{status:503,headers:{'Cache-Control':'private, no-store'}});
export const GET=unavailable;
export const POST=unavailable;
export const PUT=unavailable;
