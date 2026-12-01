import type {Metadata} from 'next';
import {env} from 'cloudflare:workers';
import {getChatGPTUser} from '../../chatgpt-auth';
import {isInterviewReviewer,type InterviewEnv} from '../../../lib/interview/database';
import {InterviewPageShell} from './interview-shells';
export const metadata:Metadata={title:'入社笔试 · SNN 社团',description:'SNN 入社线上笔试：基础知识与 AI 应用能力结合，包含单选、多选、判断、简答及情景题。'};
export const dynamic='force-dynamic';
export default async function InterviewPage(){
 const user=await getChatGPTUser();
 const allowed=Boolean(user&&isInterviewReviewer(env as unknown as InterviewEnv,user.email,user.userId));
 const isCloudflareAuth=(env as unknown as InterviewEnv).SNN_INTERVIEW_AUTH_PROVIDER==='cloudflare';
 return <InterviewPageShell allowed={allowed} isCloudflareAuth={isCloudflareAuth}/>;
}
