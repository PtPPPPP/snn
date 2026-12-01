import type {Metadata} from 'next';
import {env} from 'cloudflare:workers';
import {getChatGPTUser,chatGPTSignInPath,chatGPTSignOutPath} from '../../../chatgpt-auth';
import {isInterviewReviewer,type InterviewEnv} from '../../../../lib/interview/database';
import {ReviewPageShell} from '../interview-shells';
export const dynamic='force-dynamic';
export const metadata:Metadata={title:'入社笔试阅卷 · SNN 社团',robots:{index:false,follow:false}};
export default async function ReviewPage(){
 const user=await getChatGPTUser();
 const allowed=Boolean(user&&isInterviewReviewer(env as unknown as InterviewEnv,user.email,user.userId));
 const isCloudflareAuth=(env as unknown as InterviewEnv).SNN_INTERVIEW_AUTH_PROVIDER==='cloudflare';
 return <ReviewPageShell userDisplayName={user?.displayName??null} allowed={allowed} isCloudflareAuth={isCloudflareAuth} signInPath={chatGPTSignInPath('/join/interview/review')} signOutPath={chatGPTSignOutPath('/join/interview/review')}/>;
}
