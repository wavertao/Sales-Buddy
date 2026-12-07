import {Router} from 'express';
import {z} from 'zod';
import {homeWorkbench,requestGeneration,currentGeneration,cuePage,cueDetail,setCueState,launchCueConversation,taskPage,createPersonalTask,setTaskStatus,personalActivities} from './home-workbench.ts';
import {businessDay} from '../../../packages/workbench.ts';
import {now} from './db.ts';
import {crmCall} from './crm.ts';
import {groupedTasks,dailyTaskReport,retryTaskReports,linkTaskInsight,parseTaskCapture} from './workbench-goals.ts';
const r=Router();
const page=z.coerce.number().int().min(0).max(100000).default(0);
const dayQuery=(v:unknown)=>z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v=>!Number.isNaN(Date.parse(v))&&businessDay(v+'T12:00:00+08:00')===v,'日期无效').parse(v||businessDay(now()));
r.get('/my-goals/tasks',(req,res)=>res.json(groupedTasks(res.locals.user,z.enum(['overdue','today','week','later','completed']).optional().parse(req.query.group),page.parse(req.query.page))));
r.get('/my-daily-report',(req,res)=>res.json(dailyTaskReport(res.locals.user,dayQuery(req.query.date))));
r.post('/my-daily-report/retry',(_,res)=>res.json(retryTaskReports(res.locals.user)));
r.post('/my-tasks/capture',async(req,res)=>res.json(await parseTaskCapture(res.locals.user,req.body)));
r.post('/my-tasks/:id/insight-links',(req,res)=>res.json(linkTaskInsight(res.locals.user,String(req.params.id),z.object({insightId:z.string().min(1)}).strict().parse(req.body).insightId)));
r.get('/home-workbench',(_,res)=>{requestGeneration(res.locals.user);res.json(homeWorkbench(res.locals.user));});
r.get('/workbench-generations',(_,res)=>res.json({generation:currentGeneration(res.locals.user)}));
r.get('/magic-cues',(req,res)=>res.json(cuePage(res.locals.user,z.enum(['in_progress','completed']).default('in_progress').parse(req.query.status),page.parse(req.query.page))));
r.get('/magic-cues/:id',(req,res)=>res.json(cueDetail(res.locals.user,String(req.params.id))));
r.patch('/magic-cues/:id',(req,res)=>{const b=z.object({status:z.enum(['in_progress','completed']).optional(),feedback:z.enum(['like','dislike']).nullable().optional()}).strict().parse(req.body);res.json(setCueState(res.locals.user,String(req.params.id),b.status,b.feedback));});
r.post('/magic-cues/:id/conversation',(req,res)=>res.json(launchCueConversation(res.locals.user,String(req.headers.authorization||'').replace(/^Bearer /,''),String(req.params.id))));
r.get('/my-tasks',(req,res)=>res.json(taskPage(res.locals.user,z.enum(['pending','completed']).default('pending').parse(req.query.status),page.parse(req.query.page))));
r.post('/my-tasks',(req,res)=>res.status(201).json(createPersonalTask(res.locals.user,req.body)));
r.patch('/my-tasks/:id/status',(req,res)=>res.json(setTaskStatus(res.locals.user,String(req.params.id),z.object({status:z.enum(['pending','completed'])}).strict().parse(req.body).status)));
r.get('/my-schedule',(req,res)=>{
 const date=dayQuery(req.query.date);
 const end=req.query.end===undefined?date:dayQuery(req.query.end);
 const duration=Date.parse(end)-Date.parse(date);
 z.number().min(0).max(41*86400000).parse(duration);
 res.json({date,...(req.query.end===undefined?{}:{end}),records:personalActivities(res.locals.user,date,end)});
});
const newSchedule=z.strictObject({
 fields:z.strictObject({
  name:z.string().trim().min(1).max(200),
  customerId:z.string().trim().min(1).max(100),
  scheduledAt:z.string().datetime({offset:true}),
  description:z.string().trim().max(10000).optional(),
  activityType:z.string().trim().min(1).max(100).optional(),
 }),
 requestId:z.string().min(1).max(100),
});
r.post('/my-schedule',(req,res)=>{
 const input=newSchedule.parse(req.body);
 const result=crmCall(res.locals.user,'create_business_activity_from_ui',input);
 res.status(201).json({record:result.records[0]});
});
export const workbenchRoutes=r;
