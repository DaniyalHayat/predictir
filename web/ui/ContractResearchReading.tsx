'use client';
import {dateLabel} from './api.mjs';
import {newsURL} from './news-reading.mjs';

type Source={url?:string;name?:string;label?:string};
type Report=Source&{title?:string;excerpt?:string;why_relevant?:string;impact?:string;published_at?:string;retrieved_at?:string;as_of?:string;match_scope?:string};
type Evidence={ticker?:string;items?:Report[];summary?:string|string[];long_read?:string|string[]};
type Reading={ticker:string;title?:string;market?:{ticker:string;yes_sub_title?:string;close_time?:string;expected_expiration_time?:string;rules_primary?:string;rules_secondary?:string};
  forecast?:{probability?:number|null;model_name?:string;reason?:string;source_as_of?:string;max_source_age_seconds?:number;independent_forecast?:boolean;validation?:{reason?:string}};
  analysis?:{summary?:string|string[];long_read?:string|string[]};evidence?:Evidence|Report[];
  opinion?:{reason?:string};decision?:{reasons?:string[];validation_note?:string};model_selection?:{reason?:string};
  rules?:{primary?:string;secondary?:string;close_time?:string;settlement_sources?:Source[]};
  drivers?:{name?:string;detail?:string;url?:string}[];sources?:Source[];
  extensions?:{sports?:{coverage?:{partial?:boolean;schedules_expected?:number;schedules_returned?:number}}}};
type Props={value:Reading;evidence?:Evidence|null;long?:boolean;stale?:boolean};
const paragraphs=(value:unknown):string[]=>Array.isArray(value)?value.filter(row=>typeof row==='string'&&row.trim()):typeof value==='string'?value.split(/\n+/).filter(Boolean):[];
const validDate=(value?:string)=>typeof value==='string'&&Number.isFinite(Date.parse(value));

export default function ContractResearchReading({value,evidence,long=false,stale=false}:Props){
  const market=value.market?.ticker===value.ticker?value.market:null,forecast=value.forecast;
  const probability=forecast?.probability,age=Date.now()-Date.parse(forecast?.source_as_of||''),sourceLimit=forecast?.max_source_age_seconds;
  const maximumAge=typeof sourceLimit==='number'&&Number.isFinite(sourceLimit)&&sourceLimit>0?Math.min(86400,sourceLimit)*1000:86400000;
  const forecastCurrent=typeof probability==='number'&&Number.isFinite(probability)&&probability>=0&&probability<=1&&forecast?.independent_forecast!==false&&age>=-5000&&age<=maximumAge;
  const staleAnalysis=stale||Number.isFinite(probability)&&!forecastCurrent;
  const embedded=!Array.isArray(value.evidence)&&(!value.evidence?.ticker||value.evidence.ticker===value.ticker)?value.evidence:null;
  const reporting=evidence?.ticker===value.ticker?evidence:embedded;
  const analysis=staleAnalysis?null:long?(value.analysis?.long_read||reporting?.long_read||value.analysis?.summary):(value.analysis?.summary||reporting?.summary);
  const primary=value.rules?.primary||market?.rules_primary,secondary=value.rules?.secondary||market?.rules_secondary;
  const close=market?.close_time||value.rules?.close_time,expiration=market?.expected_expiration_time;
  const reason=staleAnalysis?'The inputs are being refreshed. Recheck the current research before relying on the displayed figures.':
    value.decision?.reasons?.[0]||forecast?.reason||value.opinion?.reason;
  const independent=forecastCurrent&&!stale;
  const sources=(value.rules?.settlement_sources||[]).flatMap(source=>{
    const url=newsURL(source.url);return url?[{...source,url}]:[];
  }).slice(0,long?4:2);
  const rawReports=reporting?.items||(Array.isArray(value.evidence)?value.evidence:[]);
  const reports=rawReports.filter(report=>newsURL(report.url)).slice(0,long?4:1);
  const otherReasons=[...new Set([...(value.decision?.reasons||[]),value.model_selection?.reason,forecast?.validation?.reason].filter((row):row is string=>Boolean(row)&&row!==reason))];
  const coverage=value.extensions?.sports?.coverage;
  return <section className="reading-copy" aria-label="Analysis explanation">
    <h4>{long?'The contract and the evidence':'What decides this contract'}</h4>
    {paragraphs(analysis).map((paragraph,index)=><p key={'analysis-'+index}>{paragraph}</p>)}
    {market?.yes_sub_title&&<p><strong>YES outcome:</strong> {market.yes_sub_title}</p>}
    {primary?<p><strong>Settlement condition:</strong> {primary}</p>:<p>The exact settlement condition was not returned. Open the exchange rules before interpreting this outcome.</p>}
    {long&&secondary&&<p><strong>Qualifying conditions:</strong> {secondary}</p>}
    {(validDate(close)||validDate(expiration))&&<p>
      {validDate(close)&&<>Scheduled close: <time dateTime={close}>{dateLabel(close)}</time>. </>}
      {validDate(expiration)&&<>Expected expiration: <time dateTime={expiration}>{dateLabel(expiration)}</time>.</>}
    </p>}
    {sources.length>0&&<p><strong>Settlement source{sources.length>1?'s':''}:</strong> {sources.map((source,index)=><span key={source.url}>{index>0?' · ':''}<a href={source.url} target="_blank" rel="noreferrer">{source.name||source.label||new URL(source.url).hostname}</a></span>)}</p>}
    <h4>{independent?'How to interpret the estimate':'What remains unverified'}</h4>
    {reason&&<p>{reason}</p>}
    {independent?<p>{forecast?.model_name||'The independent model'} estimates the outcome. Compare its uncertainty range with the actual entry cost, including fees and available depth.</p>:
      <p>The available rules and dated evidence explain what must happen. They do not supply an independent probability or a supported entry size. An exchange quote is the current price to compare with a separate thesis.</p>}
    {reports.length>0?<><h4>Evidence to check</h4>{reports.map((report,index)=>{
      const timestamp=report.published_at||report.retrieved_at||report.as_of;
      return <div className="news-brief-section" key={report.url||index}>
        <p><a href={newsURL(report.url)||undefined} target="_blank" rel="noreferrer">{report.title||report.label||report.name||'Source record'}</a>{validDate(timestamp)&&<> · <time dateTime={timestamp}>{dateLabel(timestamp)}</time></>}{report.match_scope==='related'?' · Related context':''}</p>
        {report.excerpt&&<p>{report.excerpt}</p>}{long&&report.why_relevant&&<p>{report.why_relevant}</p>}{long&&report.impact&&<p>{report.impact}</p>}
      </div>;
    })}</>:<p>No matched reporting is available in this research packet. The contract-news section shows the separate reporting check and its coverage.</p>}
    {long&&<>
      {(value.drivers||[]).filter(driver=>driver.name&&driver.detail).slice(0,4).map((driver,index)=><p key={driver.name||index}><strong>{driver.name}:</strong> {driver.detail}{newsURL(driver.url)&&<> <a href={newsURL(driver.url)||undefined} target="_blank" rel="noreferrer">Open source</a></>}</p>)}
      {otherReasons.slice(0,4).map(note=><p key={note}>{note}</p>)}
      {coverage?.partial&&<p>{Number.isFinite(coverage.schedules_expected)&&Number.isFinite(coverage.schedules_returned)?`The source returned ${coverage.schedules_returned} of ${coverage.schedules_expected} requested schedules.`:'Schedule coverage is incomplete.'} Missing games stay out of the matchup history.</p>}
      {value.decision?.validation_note&&<p>{value.decision.validation_note}</p>}
    </>}
  </section>;
}
