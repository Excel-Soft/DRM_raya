-- Seeds DRM Setting -> Scheduled Jobs -> Email Templates with the old DRM cron emails,
-- recreated from emails/*.php (same subjects, wording and columns; variables instead of PHP).
-- Only inserts a template when the same job type has no template with that name yet.
-- Rollback: seed-old-email-templates.rollback.sql (deletes only the rows this script added).
BEGIN;
CREATE TABLE IF NOT EXISTS migration_meta.seeded_email_templates (id uuid PRIMARY KEY, seeded_at timestamptz NOT NULL DEFAULT now());
WITH ins AS (
  INSERT INTO drm.email_templates (name, audience, job_type, subject, body_html)
  SELECT $tpl$Daily Task Report PP (management)$tpl$, 'management', 'pp_daily_tasks', $tpl$Daily Task Report PP$tpl$, $tpl$<div style="font-family:Arial,sans-serif;font-size:13px;color:#1f2937">
<p style="margin:0 0 10px;color:#6b7280">{{department.name}} &middot; {{report.date}}</p>
<table border="1" cellpadding="6" cellspacing="0" style="border-collapse:collapse;border-color:#d1d5db;font-size:12px;width:100%">
<thead><tr style="background:#f1f5f9"><th align="left">Name</th><th align="left">Company</th><th align="left">Project</th><th align="left">Free</th><th align="left">Task</th><th align="left">Status</th><th align="left">Run</th><th align="left">Spent</th></tr></thead>
<tbody>
{{#each tasks}}<tr style="vertical-align:middle">
<td><h5 style="font-size:12px;margin:0">{{employeeName}}</h5><p style="margin:4px 0 0;color:#6b7280">{{loginTime}}</p></td>
<td>{{company}}</td>
<td>{{project}}<p style="color:#6b7280;margin:4px 0 0"><b>Task:</b> {{taskName}}</p><p style="color:#6b7280;margin:2px 0 0"><b>Detail:</b> {{detail}}</p></td>
<td>{{freeTime}}</td>
<td>{{allotted}}</td>
<td>{{status}}</td>
<td><span style="background:#e5e7eb;color:#374151;border-radius:10px;padding:2px 8px;font-size:11px">{{runTime}}</span></td>
<td>{{totalSpent}}</td>
</tr>{{else}}<tr><td colspan="8" align="center" style="color:#6b7280">No tasks were worked on today.</td></tr>{{/each}}
</tbody>
</table>
<p style="color:#9ca3af;font-size:11px;margin-top:12px">Sent automatically by Web Excels DRM.</p>
</div>$tpl$
   WHERE NOT EXISTS (SELECT 1 FROM drm.email_templates WHERE job_type = 'pp_daily_tasks' AND name = $tpl$Daily Task Report PP (management)$tpl$)
  RETURNING id)
INSERT INTO migration_meta.seeded_email_templates (id) SELECT id FROM ins;
WITH ins AS (
  INSERT INTO drm.email_templates (name, audience, job_type, subject, body_html)
  SELECT $tpl$Project Delay Notice (management)$tpl$, 'management', 'project_delay_notice', $tpl$Project Delay Notice$tpl$, $tpl$<div style="font-family:Arial,sans-serif;font-size:13px;color:#1f2937">
<p style="margin:0 0 10px">Dear Team,<br>
I regret to inform you that our projects is facing unexpected delays due to unforeseen challenges.<br> We are actively working to resolve the issues and will provide a detailed update on <b>{{report.date}}</b>.</p>
<p style="margin:0 0 8px;color:#6b7280">Department: {{department.name}}</p>
<table border="1" cellpadding="6" cellspacing="0" style="border-collapse:collapse;border-color:#d1d5db;font-size:12px">
<thead><tr style="background:#f1f5f9"><th align="left">Company</th><th align="left">Project</th><th align="left">Dead Line</th></tr></thead>
<tbody>
{{#each projects}}<tr><td>&nbsp;&nbsp;<b>{{company}}</b>&nbsp;&nbsp;</td><td>&nbsp;&nbsp;{{project}}&nbsp;&nbsp;</td><td>&nbsp;&nbsp;{{deadline}}&nbsp;&nbsp;</td></tr>{{else}}<tr><td colspan="3" align="center" style="color:#6b7280">No projects are near their deadline.</td></tr>{{/each}}
</tbody>
</table>
<p style="margin:12px 0 0">Thank you for your understanding.</p>
<p style="color:#9ca3af;font-size:11px;margin-top:12px">Sent automatically by Web Excels DRM.</p>
</div>$tpl$
   WHERE NOT EXISTS (SELECT 1 FROM drm.email_templates WHERE job_type = 'project_delay_notice' AND name = $tpl$Project Delay Notice (management)$tpl$)
  RETURNING id)
INSERT INTO migration_meta.seeded_email_templates (id) SELECT id FROM ins;
WITH ins AS (
  INSERT INTO drm.email_templates (name, audience, job_type, subject, body_html)
  SELECT $tpl$Daily Project Report (management)$tpl$, 'management', 'department_daily_dashboard', $tpl$Daily Project Report {{department.name}}$tpl$, $tpl$<div style="font-family:Arial,sans-serif;font-size:13px;color:#1f2937;padding:10px">
<p style="margin:0 0 10px;color:#6b7280">{{department.name}} &middot; {{report.date}}</p>
{{#each sections}}<div style="display:inline-block;vertical-align:top;width:48%;min-width:320px;margin:0 1% 12px 0">
<table style="border-collapse:collapse;width:100%">
<tr><td colspan="5" style="background-color:{{#if isAlert}}#FF0000{{else}}#018b4d{{/if}};color:white;font-size:16px;text-align:center;padding:10px">{{title}} ({{count}})</td></tr>
<tr>{{#each columns}}<th style="padding:5px 8px;font-weight:600;border:1px solid gainsboro;font-size:14px;text-align:left;background-color:#eee">{{name}}</th>{{/each}}</tr>
<tbody>
{{#each rows}}{{#if isGroup}}<tr><th style="border:1px solid gainsboro"></th><th colspan="4" style="padding:5px 8px;border:1px solid gainsboro;text-align:left;color:#0aa2c0;font-size:13px">{{groupLabel}}</th></tr>{{else}}<tr>{{#each cells}}<td style="font-size:13px;padding:5px 8px;border:1px solid gainsboro;font-weight:500;text-align:left;white-space:nowrap">{{value}}</td>{{/each}}</tr>{{/if}}{{else}}<tr><td colspan="5" style="font-size:13px;padding:5px 8px;border:1px solid gainsboro;color:#6b7280;text-align:center">No records</td></tr>{{/each}}
</tbody>
</table>
</div>{{/each}}
<p style="color:#9ca3af;font-size:11px;margin-top:12px">Sent automatically by Web Excels DRM.</p>
</div>$tpl$
   WHERE NOT EXISTS (SELECT 1 FROM drm.email_templates WHERE job_type = 'department_daily_dashboard' AND name = $tpl$Daily Project Report (management)$tpl$)
  RETURNING id)
INSERT INTO migration_meta.seeded_email_templates (id) SELECT id FROM ins;
WITH ins AS (
  INSERT INTO drm.email_templates (name, audience, job_type, subject, body_html)
  SELECT $tpl$Project Delay Report - CEO (management)$tpl$, 'management', 'overall_project_delay', $tpl$URGENT: {{delayed.count}} Projects Delayed - Action Required - {{report.date}}$tpl$, $tpl$<div style="font-family:Arial,sans-serif;font-size:14px;background-color:#f3f4f6;padding:15px">
<div style="background-color:#ffffff;padding:20px;border-radius:8px">
<div style="text-align:center;margin-bottom:20px"><h1 style="color:#48aa4d;margin:0;font-size:24px">Project Delay Report</h1><p style="color:#6c757d;margin:5px 0">Date: {{report.date}}</p></div>
<div style="background-color:#fff3cd;padding:12px;border-radius:5px;margin-bottom:20px;border-left:4px solid #ffc107"><h3 style="margin:0;color:#856404;font-size:16px">Critical Alert</h3></div>
<table width="100%" cellpadding="8" cellspacing="0" style="background-color:#f8f9fa;border-radius:5px;margin:15px 0;text-align:center">
<tr>
<td><div style="font-size:18px;font-weight:bold;color:#28a745">{{stageCounts.hod}}</div><div style="font-size:11px;color:#6c757d">HOD</div></td>
<td><div style="font-size:18px;font-weight:bold;color:#28a745">{{stageCounts.vasDocs}}</div><div style="font-size:11px;color:#6c757d">VAS Docs</div></td>
<td><div style="font-size:18px;font-weight:bold;color:#28a745">{{stageCounts.depApp}}</div><div style="font-size:11px;color:#6c757d">Dep App</div></td>
<td><div style="font-size:18px;font-weight:bold;color:#28a745">{{stageCounts.notAssigned}}</div><div style="font-size:11px;color:#6c757d">Not Assigned</div></td>
<td><div style="font-size:18px;font-weight:bold;color:#28a745">{{stageCounts.notStarted}}</div><div style="font-size:11px;color:#6c757d">Not Started</div></td>
<td><div style="font-size:18px;font-weight:bold;color:#28a745">{{stageCounts.qaPending}}</div><div style="font-size:11px;color:#6c757d">QA Pending</div></td>
<td><div style="font-size:18px;font-weight:bold;color:#28a745">{{stageCounts.verification}}</div><div style="font-size:11px;color:#6c757d">Verification</div></td>
<td><div style="font-size:18px;font-weight:bold;color:#28a745">{{stageCounts.deadline}}</div><div style="font-size:11px;color:#6c757d">Deadline</div></td>
</tr>
</table>
<table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:12px;margin-bottom:20px">
<thead><tr>
<th style="background-color:#48aa4d;color:white;padding:8px;text-align:left;white-space:nowrap">Project Created Date</th>
<th style="background-color:#48aa4d;color:white;padding:8px;text-align:left;white-space:nowrap">Company</th>
<th style="background-color:#48aa4d;color:white;padding:8px;text-align:left;white-space:nowrap">Project ID</th>
<th style="background-color:#48aa4d;color:white;padding:8px;text-align:left;white-space:nowrap">Project Name</th>
<th style="background-color:#48aa4d;color:white;padding:8px;text-align:left;white-space:nowrap">Department</th>
<th style="background-color:#48aa4d;color:white;padding:8px;text-align:left;white-space:nowrap">Delayed Stages</th>
</tr></thead>
<tbody>
{{#each projects}}<tr>
<td style="padding:6px 8px;border-bottom:1px solid #e9ecef;vertical-align:top">{{createdDate}}</td>
<td style="padding:6px 8px;border-bottom:1px solid #e9ecef;vertical-align:top;font-weight:500">{{company}}</td>
<td style="padding:6px 8px;border-bottom:1px solid #e9ecef;vertical-align:top">{{@index}}</td>
<td style="padding:6px 8px;border-bottom:1px solid #e9ecef;vertical-align:top">{{project}}</td>
<td style="padding:6px 8px;border-bottom:1px solid #e9ecef;vertical-align:top">{{department}}</td>
<td style="padding:6px 8px;border-bottom:1px solid #e9ecef;vertical-align:top">{{#each delays}}<span style="background-color:#28a745;color:white;padding:2px 6px;border-radius:12px;font-size:10px;margin:1px;display:inline-block">{{stage}}: {{days}}d</span> {{/each}}</td>
</tr>{{/each}}
</tbody>
</table>
<div style="margin-top:20px;padding-top:15px;border-top:2px solid #e9ecef;text-align:center;color:#6c757d">
<p><strong>Action Required:</strong> Please review these delayed projects immediately and take corrective measures.</p>
<p style="font-size:12px">Automated Report | Web Excels Project Management System | Generated: {{report.date}}</p>
</div>
</div>
</div>$tpl$
   WHERE NOT EXISTS (SELECT 1 FROM drm.email_templates WHERE job_type = 'overall_project_delay' AND name = $tpl$Project Delay Report - CEO (management)$tpl$)
  RETURNING id)
INSERT INTO migration_meta.seeded_email_templates (id) SELECT id FROM ins;
WITH ins AS (
  INSERT INTO drm.email_templates (name, audience, job_type, subject, body_html)
  SELECT $tpl$Daily D&D Department Task Report (management)$tpl$, 'management', 'dd_free_task_report', $tpl$Daily D&D Department Task Report - {{report.date}}$tpl$, $tpl$<div style="font-family:Arial,sans-serif;font-size:13px">
<div style="background-color:#3bac79;color:white;padding:15px">
<h3 style="margin:0">Daily Task D&amp;D Department Report - {{report.date}}</h3>
<div style="margin-top:10px">
<div><strong>Total Active Users:</strong> {{summary.activeUsers}}</div>
<div><strong>Total Task Time:</strong> {{summary.totalTaskTime}}</div>
<div><strong>Total Free Time:</strong> {{summary.totalFreeTime}}</div>
</div>
</div>
<table border="1" cellspacing="0" cellpadding="8" style="width:100%;font-size:12px;border-collapse:collapse">
<thead style="background-color:#34495e;color:white"><tr><th>Employee</th><th>Login Time</th><th>Total Tasks</th><th>Task Status</th><th>Assigned Time</th><th>Total Timespent</th><th>Free Time</th><th>Projects</th></tr></thead>
<tbody>
{{#each employees}}<tr>
<td><strong>{{name}}</strong><br><small>{{email}}</small></td>
<td style="text-align:center">{{loginTime}}</td>
<td style="text-align:center">{{taskCount}}</td>
<td style="text-align:center"><div style="color:#27ae60"><strong>{{doneCount}}</strong> Done</div><div style="color:#f39c12"><strong>{{workingCount}}</strong> Working</div><div style="color:#95a5a6"><strong>{{pendingCount}}</strong> Pending</div></td>
<td style="text-align:center">{{assigned}}</td>
<td style="text-align:center">{{#each timespents}}{{value}}<br>{{else}}0{{/each}}</td>
{{#if isHigh}}<td style="text-align:center;color:#e74c3c">{{freeTime}} (HIGH)</td>{{else}}{{#if isMedium}}<td style="text-align:center;color:#f39c12">{{freeTime}} (MEDIUM)</td>{{else}}<td style="text-align:center;color:#27ae60">{{freeTime}}</td>{{/if}}{{/if}}
<td>{{#each projects}}{{name}}<br>{{/each}}{{#if moreProjects}}<small style="color:#666">+{{moreProjects}} more</small>{{/if}}</td>
</tr>{{else}}<tr><td colspan="8" align="center">No D&amp;D Department tasks found for today.</td></tr>{{/each}}
</tbody>
</table>
<p style="color:#9ca3af;font-size:11px;margin-top:12px">Sent automatically by Web Excels DRM.</p>
</div>$tpl$
   WHERE NOT EXISTS (SELECT 1 FROM drm.email_templates WHERE job_type = 'dd_free_task_report' AND name = $tpl$Daily D&D Department Task Report (management)$tpl$)
  RETURNING id)
INSERT INTO migration_meta.seeded_email_templates (id) SELECT id FROM ins;
WITH ins AS (
  INSERT INTO drm.email_templates (name, audience, job_type, subject, body_html)
  SELECT $tpl$Service Daily Report (management)$tpl$, 'management', 'service_daily_activity', $tpl$Daily Report$tpl$, $tpl$<div style="font-family:Arial,sans-serif;font-size:13px;color:#1f2937">
<p style="margin:0 0 10px;color:#6b7280">{{report.branch}} Service &middot; {{report.date}}</p>
<table border="1" cellpadding="4" cellspacing="0" style="border-collapse:collapse;font-size:12px">
<thead><tr style="border-collapse:collapse"><th style="border-collapse:collapse">&nbsp;&nbsp; Name &nbsp;&nbsp;</th>{{#each methods}}<th>&nbsp;&nbsp;{{name}}&nbsp;&nbsp;</th>{{/each}}<th>&nbsp;&nbsp; Total Time &nbsp;&nbsp;</th></tr></thead>
<tbody>
{{#each rows}}<tr><td>&nbsp;&nbsp;<b>{{name}}</b>&nbsp;&nbsp;</td>{{#each cells}}<td>&nbsp;&nbsp;{{target}}({{actual}}){{percent}}%{{minutes}}&nbsp;&nbsp;</td>{{/each}}<td>&nbsp;&nbsp; W-H {{@root.workday.hours}}({{@root.workday.minutes}} M)  Spent({{totalMinutes}} M) &nbsp;&nbsp;</td></tr>{{/each}}
</tbody>
</table>
<p style="color:#9ca3af;font-size:11px;margin-top:12px">Sent automatically by Web Excels DRM.</p>
</div>$tpl$
   WHERE NOT EXISTS (SELECT 1 FROM drm.email_templates WHERE job_type = 'service_daily_activity' AND name = $tpl$Service Daily Report (management)$tpl$)
  RETURNING id)
INSERT INTO migration_meta.seeded_email_templates (id) SELECT id FROM ins;
WITH ins AS (
  INSERT INTO drm.email_templates (name, audience, job_type, subject, body_html)
  SELECT $tpl$User BV pending (management)$tpl$, 'management', 'gm_bv_pending', $tpl$⚠️ Warning: User BV Pending - Updated Report$tpl$, $tpl$<div style="font-family:Arial,sans-serif;font-size:13px;color:#212529">
<p>Attention To All Team Members,</p>
<p>Our updated records indicate companies with pending business verification (BV) that are overdue by more than {{report.days}} days.</p>
<p>Please take immediate action to complete the BV process for these companies.</p>
<table border="1" cellpadding="5" cellspacing="0" style="border-collapse:collapse;border-color:#dee2e6;font-size:11px;font-family:Arial,sans-serif;width:100%">
<thead><tr style="background-color:#17a2b8;color:#ffffff"><th>#</th><th>Company</th><th>Package</th><th>Method</th><th>Person</th><th>User Email</th><th>AB Pay Date</th><th>User BV Date</th><th>Rc/New</th><th>Days Overdue</th><th>Dropout Status</th><th>Create Date</th></tr></thead>
<tbody>{{#each rows}}<tr><td>{{@index}}</td><td>{{company}}</td><td>{{package}}</td><td>{{method}}</td><td>{{person}}</td><td>{{personEmail}}</td><td>{{payDate}}</td><td>{{bvDate}}</td><td>{{renewalType}}</td><td align="center">{{daysOverdue}}</td><td>{{dropout}}</td><td>{{createDate}}</td></tr>{{/each}}</tbody>
</table>
<p>Total Pending Records: <b>{{totals.count}}</b></p>
<p style="margin:12px 0 0">Thank you for your prompt attention to this matter.</p>
</div>$tpl$
   WHERE NOT EXISTS (SELECT 1 FROM drm.email_templates WHERE job_type = 'gm_bv_pending' AND name = $tpl$User BV pending (management)$tpl$)
  RETURNING id)
INSERT INTO migration_meta.seeded_email_templates (id) SELECT id FROM ins;
WITH ins AS (
  INSERT INTO drm.email_templates (name, audience, job_type, subject, body_html)
  SELECT $tpl$User BV pending (employee)$tpl$, 'employee', 'gm_bv_pending_user', $tpl$⚠️ Action Required: Complete Your Business Verification (BV)$tpl$, $tpl$<div style="font-family:Arial,sans-serif;font-size:13px;color:#212529">
<p>Dear {{employee.name}},</p>
<p>We hope this message finds you well.</p>
<p>Our records show that you have companies with pending business verification (BV) that require immediate attention. Please complete the BV process for the following companies:</p>
<table border="1" cellpadding="5" cellspacing="0" style="border-collapse:collapse;border-color:#dee2e6;font-size:12px;font-family:Arial,sans-serif;width:100%">
<thead><tr style="background-color:#dc3545;color:#ffffff"><th>Company Name</th><th>Package</th><th>AB Pay Date</th><th>User BV Date</th><th>Days Overdue</th><th>Status</th></tr></thead>
<tbody>{{#each rows}}<tr><td>{{company}}</td><td>{{package}}</td><td>{{payDate}}</td><td>{{bvDate}}</td><td align="center">{{daysOverdue}}</td><td>{{dropout}}</td></tr>{{/each}}</tbody>
</table>
<p>Please complete your BV process as soon as possible to avoid any service interruptions.</p>
<p>If you need assistance, please contact our support team.</p>
<p>Best regards,<br>WebExcels Team</p>
</div>$tpl$
   WHERE NOT EXISTS (SELECT 1 FROM drm.email_templates WHERE job_type = 'gm_bv_pending_user' AND name = $tpl$User BV pending (employee)$tpl$)
  RETURNING id)
INSERT INTO migration_meta.seeded_email_templates (id) SELECT id FROM ins;
WITH ins AS (
  INSERT INTO drm.email_templates (name, audience, job_type, subject, body_html)
  SELECT $tpl$Extra discount alert (management)$tpl$, 'management', 'extra_discount_alert', $tpl$⚠️ Important Notification: Balance and Discount Thresholds$tpl$, $tpl$<div style="font-family:Arial,sans-serif;font-size:13px;color:#212529">
<p>Attention To All Team Members,</p>
<p>We would like to inform you that we will send a notification under the following conditions:<br>
<b>Extra Discount Received</b>: When your balance crosses ${{totals.extraDiscountReceived}} USD.<br>
<b>Balance Threshold</b>: When your balance crosses ${{report.thresholdText}} USD.<br>
<b>VM Extra Discount</b>: If the available balance <b>${{totals.availableBalance}} USD</b> is low and any extra discount <b>${{totals.extraDiscountUnpaid}} USD</b> is greater.<br>
Please ensure that you regularly monitor your account to stay updated on your balance and potential discounts.</p>
<table border="1" cellpadding="5" cellspacing="0" style="border-collapse:collapse;border-color:#dee2e6;font-size:11px;font-family:Arial,sans-serif;width:100%">
<thead><tr style="background-color:#17a2b8;color:#ffffff"><th>#</th><th>Company</th><th>Package</th><th>Price</th><th>Extra Discount</th><th>Method</th><th>Person</th><th>Rc/New</th><th>Days</th><th>Date</th></tr></thead>
<tbody>{{#each rows}}<tr><td>{{@index}}</td><td>{{company}}</td><td>{{package}}</td><td>{{price}}</td><td>{{extraDiscount}}</td><td>{{method}}</td><td>{{person}}</td><td>{{renewalType}}</td><td align="center">{{days}}</td><td>{{date}}</td></tr>{{/each}}</tbody>
<tr style="font-weight:bold"><td></td><td>Total</td><td></td><td></td><td>{{totals.extraDiscountSum}}</td><td></td><td></td><td></td><td></td><td></td></tr>
</table>
<p style="margin:12px 0 0">Thank you for your prompt attention to this matter.</p>
</div>$tpl$
   WHERE NOT EXISTS (SELECT 1 FROM drm.email_templates WHERE job_type = 'extra_discount_alert' AND name = $tpl$Extra discount alert (management)$tpl$)
  RETURNING id)
INSERT INTO migration_meta.seeded_email_templates (id) SELECT id FROM ins;
WITH ins AS (
  INSERT INTO drm.email_templates (name, audience, job_type, subject, body_html)
  SELECT $tpl$Daily closing (management)$tpl$, 'management', 'daily_closing', $tpl$Daily Closing$tpl$, $tpl$<div style="font-family:Arial,sans-serif;font-size:13px;color:#212529">
<table border="1" cellpadding="5" cellspacing="0" style="border-collapse:collapse;border-color:#dee2e6;font-size:12px;font-family:Arial,sans-serif;width:100%">
<thead>
<tr style="background-color:#fcf0db;text-align:center"><td colspan="4">Start: {{period.start}} End: {{period.end}}</td></tr>
<tr><th style="background-color:#d6f3e9">Dollar</th><th style="background-color:#d6f3e9">Amount</th><th style="background-color:#fde1e1">Cash</th><th style="background-color:#fde1e1">Amount</th></tr>
</thead>
<tbody>{{#each rows}}<tr><td><b>{{label}}</b></td><td>{{value}}</td><td><b>{{cashLabel}}</b></td><td>{{cashValue}}</td></tr>{{/each}}</tbody>
</table>
<p style="margin:12px 0 0">Thank you for your prompt attention to this matter.</p>
</div>$tpl$
   WHERE NOT EXISTS (SELECT 1 FROM drm.email_templates WHERE job_type = 'daily_closing' AND name = $tpl$Daily closing (management)$tpl$)
  RETURNING id)
INSERT INTO migration_meta.seeded_email_templates (id) SELECT id FROM ins;
WITH ins AS (
  INSERT INTO drm.email_templates (name, audience, job_type, subject, body_html)
  SELECT $tpl$Martini pending (management)$tpl$, 'management', 'martini_pending', $tpl$Martini Pending$tpl$, $tpl$<div style="font-family:Arial,sans-serif;font-size:13px;color:#212529">
<p>Attention To All Team Members,</p>
<p>Hi there! We are sorry to inform you that our response time has been delayed by more than {{report.hours}} hours.</p>
<table border="1" cellpadding="5" cellspacing="0" style="border-collapse:collapse;border-color:#dee2e6;font-size:12px;font-family:Arial,sans-serif;width:100%">
<thead><tr style="background-color:#17a2b8;color:#ffffff"><th>#</th><th>Date</th><th>Buyer</th><th>Email</th><th>Dollar Rate</th><th>Dollar</th></tr></thead>
<tbody>{{#each rows}}<tr><td>{{@index}}</td><td>{{date}}</td><td>{{buyer}}</td><td>{{buyerEmail}}</td><td>{{rate}}</td><td>$ {{dollars}}</td></tr>{{/each}}</tbody>
<tr><td><b>Total</b></td><td></td><td></td><td></td><td></td><td><b>$ {{totals.dollars}}</b></td></tr>
</table>
<p style="margin:12px 0 0">Thank you for your prompt attention to this matter.</p>
</div>$tpl$
   WHERE NOT EXISTS (SELECT 1 FROM drm.email_templates WHERE job_type = 'martini_pending' AND name = $tpl$Martini pending (management)$tpl$)
  RETURNING id)
INSERT INTO migration_meta.seeded_email_templates (id) SELECT id FROM ins;
WITH ins AS (
  INSERT INTO drm.email_templates (name, audience, job_type, subject, body_html)
  SELECT $tpl$Pending GM from accounts (management)$tpl$, 'management', 'payment_pending_accounts', $tpl$Pending Gm From Account$tpl$, $tpl$<div style="font-family:Arial,sans-serif;font-size:13px;color:#212529">
<p>Attention To All Team Members,</p>
<p>Hi there! We are sorry to inform you that our response time has been delayed by more than {{report.hours}} hours.</p>
<table border="1" cellpadding="5" cellspacing="0" style="border-collapse:collapse;border-color:#dee2e6;font-size:12px;font-family:Arial,sans-serif;width:100%">
<thead><tr style="background-color:#17a2b8;color:#ffffff"><th>#</th><th>Date</th><th>Company</th><th>Package</th><th>Person</th><th>Dollar</th><th>Pkr</th></tr></thead>
<tbody>{{#each rows}}<tr><td>{{@index}}</td><td>{{date}}</td><td>{{company}}</td><td>{{package}}</td><td>{{person}}</td><td>$ {{dollars}}</td><td>{{pkr}}</td></tr>{{/each}}</tbody>
<tr><td><b>Total</b></td><td></td><td></td><td></td><td></td><td><b>$ {{totals.dollars}}</b></td><td><b>{{totals.pkr}}</b></td></tr>
</table>
<p style="margin:12px 0 0">Thank you for your prompt attention to this matter.</p>
</div>$tpl$
   WHERE NOT EXISTS (SELECT 1 FROM drm.email_templates WHERE job_type = 'payment_pending_accounts' AND name = $tpl$Pending GM from accounts (management)$tpl$)
  RETURNING id)
INSERT INTO migration_meta.seeded_email_templates (id) SELECT id FROM ins;
WITH ins AS (
  INSERT INTO drm.email_templates (name, audience, job_type, subject, body_html)
  SELECT $tpl$Payments recovery (management)$tpl$, 'management', 'payments_recovery', $tpl$Payments Recovery$tpl$, $tpl$<div style="font-family:Arial,sans-serif;font-size:13px;color:#212529">
<p>Attention To All Team Members,</p>
<p>Please be advised that payments for company accounts are expected to be settled by the due date. We have noticed some delays in payments recently.</p>
<p>To avoid any interruptions to your services, kindly ensure that your payments are made promptly.</p>
<table border="1" cellpadding="5" cellspacing="0" style="border-collapse:collapse;border-color:#dee2e6;font-size:12px;font-family:Arial,sans-serif;width:100%">
<thead><tr style="background-color:#d1e7dd"><th>No</th><th>Installment Date</th><th>Company</th><th>Person</th><th>Grand Total Dollar</th><th>Grand Total Pkr</th><th>Cheque No</th><th>Pay</th><th>Due</th><th>Create Date</th></tr></thead>
<tbody>{{#each rows}}<tr><th>{{@index}}</th><th>{{installmentDate}}</th><td{{#if isOverdue}} style="color:#dc3545"{{/if}}>{{company}}</td><td>{{person}}</td><td>$ {{totalDollars}}</td><td>{{totalPkr}}</td><td>{{chequeNo}}</td><td>$ {{paid}}</td><td>$ {{due}}</td><td>{{createDate}}</td></tr>{{/each}}
<tr><th>Total</th><th></th><th></th><th></th><th>$ {{totals.dollars}}</th><th>{{totals.pkr}}</th><th></th><th>$ {{totals.paid}}</th><th>$ {{totals.due}}</th><th></th></tr>
</tbody>
</table>
<p>Thank you for your understanding.</p>
</div>$tpl$
   WHERE NOT EXISTS (SELECT 1 FROM drm.email_templates WHERE job_type = 'payments_recovery' AND name = $tpl$Payments recovery (management)$tpl$)
  RETURNING id)
INSERT INTO migration_meta.seeded_email_templates (id) SELECT id FROM ins;
WITH ins AS (
  INSERT INTO drm.email_templates (name, audience, job_type, subject, body_html)
  SELECT $tpl$Late attendance notice (employee)$tpl$, 'employee', 'late_attendance_employee', $tpl$Late Attendance Notification$tpl$, $tpl$<div style="max-width:600px;margin:0 auto;padding:20px;border:1px solid #dddddd;border-radius:5px;font-family:Arial,sans-serif;line-height:1.6;color:#333333">
<div style="background-color:#f8f8f8;padding:10px;border-bottom:1px solid #dddddd;text-align:center"><h2 style="margin:0">Late Attendance Notification</h2></div>
<div style="padding:20px 0">
<p>Dear <strong>{{employee.name}}</strong>,</p>
<p>Our records indicate that you arrived at <span style="font-weight:bold;color:#d9534f">{{attendance.checkIn}}</span> today, which is <span style="font-weight:bold;color:#d9534f">{{attendance.minutesLate}} minutes</span> later than the expected arrival time of {{attendance.expectedTime}}.</p>
<p>This late attendance was recorded in the <span style="font-weight:bold;color:#4a76a8">{{attendance.source}}</span>.</p>
<p>Regular and punctual attendance is essential for maintaining workplace productivity and demonstrating professionalism. Please make necessary arrangements to arrive on time in the future.</p>
<p>If you believe this is an error or have any questions, please contact your branch manager.</p>
<p>Thank you for your understanding and cooperation.</p>
<p>Best regards,<br>HR Department<br>WebExcels</p>
</div>
<div style="font-size:12px;color:#777777;text-align:center;border-top:1px solid #dddddd;padding-top:10px"><p>This is an automated notification. Please do not reply to this email.</p></div>
</div>$tpl$
   WHERE NOT EXISTS (SELECT 1 FROM drm.email_templates WHERE job_type = 'late_attendance_employee' AND name = $tpl$Late attendance notice (employee)$tpl$)
  RETURNING id)
INSERT INTO migration_meta.seeded_email_templates (id) SELECT id FROM ins;
WITH ins AS (
  INSERT INTO drm.email_templates (name, audience, job_type, subject, body_html)
  SELECT $tpl$Daily late attendance report (management)$tpl$, 'management', 'late_attendance_summary', $tpl${{#if report.branch}}{{report.branch}} Branch - Late Attendance Report{{else}}Daily Late Attendance Report{{/if}} - {{report.date}}$tpl$, $tpl$<div style="max-width:600px;margin:0 auto;padding:20px;border:1px solid #dddddd;border-radius:5px;font-family:Arial,sans-serif;line-height:1.6;color:#333333;max-width:800px">
<div style="background-color:#4a76a8;color:#ffffff;padding:10px;text-align:center"><h2 style="margin:0">{{#if report.branch}}Late Attendance Report{{else}}Daily Late Attendance Report{{/if}}</h2><p style="margin:4px 0 0">{{report.date}}</p></div>
{{#if report.branch}}<div style="background-color:#e8f0fe;padding:8px;text-align:center"><h3 style="margin:0">{{report.branch}} Branch</h3></div>{{/if}}
<div style="padding:20px 0">
<p>Dear {{#if report.branch}}{{report.branch}} Branch Manager{{else}}Management{{/if}},</p>
<p>{{#if report.branch}}This is your branch-specific late attendance report for today. A total of <strong>{{totals.late}}</strong> employees from your branch were late.{{else}}This is an automated report of employees who arrived late today. A total of <strong>{{totals.late}}</strong> employees were late.{{/if}}</p>
<table border="1" cellpadding="8" cellspacing="0" style="border-collapse:collapse;border-color:#dddddd;width:100%;font-size:13px">
<thead><tr style="background-color:#f2f2f2"><th>#</th><th>{{#if report.branch}}Employee Name{{else}}Name{{/if}}</th><th>Email</th><th>Check-in Time</th><th>Minutes Late</th>{{#if report.branch}}<th>System</th>{{/if}}</tr></thead>
<tbody>{{#each branches}}<tr><td colspan="{{#if @root.report.branch}}6{{else}}5{{/if}}" style="background-color:#f0f0f0;font-weight:bold;padding:8px">Branch: {{name}} - {{count}} late employee(s)</td></tr>
{{#each employees}}<tr><td>{{@index}}</td><td>{{name}}{{#if hasSpecialThreshold}} <span style="color:#4a76a8;font-size:11px">(Expected: {{expectedTime}})</span>{{/if}}</td><td>{{email}}</td><td>{{checkIn}}</td><td style="font-weight:bold;color:{{#if isSevere}}#d9534f{{else}}{{#if isModerate}}#f0ad4e{{else}}#5bc0de{{/if}}{{/if}}">{{minutesLate}} minutes</td>{{#if @root.report.branch}}<td>{{source}}</td>{{/if}}</tr>{{/each}}{{/each}}</tbody>
</table>
<div style="background-color:#f9f9f9;padding:10px;margin-top:16px;border-left:4px solid #4a76a8">
<h3 style="margin:0 0 6px">{{#if report.branch}}Branch Summary{{else}}Summary{{/if}}</h3>
{{#if report.branch}}<p style="margin:0">Branch: <strong>{{report.branch}}</strong></p>{{/if}}
<p style="margin:0">Total Late Employees: <strong>{{totals.late}}</strong></p>
<p style="margin:0">Report Generated: <strong>{{report.generatedAt}}</strong></p>
</div>
<p>{{#if report.branch}}Please follow up with the above employees regarding their late attendance. Individual notification emails have also been sent to each employee.{{else}}Individual notification emails have been sent to each late employee.{{/if}}</p>
<p>Best regards,<br>HR Department<br>WebExcels</p>
</div>
<div style="font-size:12px;color:#777777;text-align:center;border-top:1px solid #dddddd;padding-top:10px"><p>This is an automated report. Please do not reply to this email.</p></div>
</div>$tpl$
   WHERE NOT EXISTS (SELECT 1 FROM drm.email_templates WHERE job_type = 'late_attendance_summary' AND name = $tpl$Daily late attendance report (management)$tpl$)
  RETURNING id)
INSERT INTO migration_meta.seeded_email_templates (id) SELECT id FROM ins;
WITH ins AS (
  INSERT INTO drm.email_templates (name, audience, job_type, subject, body_html)
  SELECT $tpl$Renewal reminder (customer)$tpl$, 'customer', 'domain_renewal_reminder', $tpl$Renewal Reminder: Domain, Hosting & SSL Certificate$tpl$, $tpl$<div style="font-family:Arial,sans-serif;font-size:13px;color:#212529;line-height:1.5">
<p>Dear {{customer.name}},</p>
<p>This is a friendly reminder that {{report.serviceWord}} of your domain, web hosting, and SSL certificate are due for renewal soon for:</p>
<p>{{#each items}}{{domain}}{{#if typeLabel}} ({{typeLabel}}){{/if}} — Expiry: {{expiry}}<br>{{/each}}</p>
<p>Kindly find the attached renewal proposal and arrange the payment on time to avoid any service interruption or website downtime.</p>
<p>For renewal assistance, please feel free to contact us.</p>
<p>Best regards,<br>Support Team{{#if company.phone}}<br>UAN {{company.phone}}{{/if}}</p>
</div>$tpl$
   WHERE NOT EXISTS (SELECT 1 FROM drm.email_templates WHERE job_type = 'domain_renewal_reminder' AND name = $tpl$Renewal reminder (customer)$tpl$)
  RETURNING id)
INSERT INTO migration_meta.seeded_email_templates (id) SELECT id FROM ins;
WITH ins AS (
  INSERT INTO drm.email_templates (name, audience, job_type, subject, body_html)
  SELECT $tpl$Alibaba payment confirmation (user)$tpl$, 'user', 'alibaba_temp_payment', $tpl$Alibaba Payment Confirmation$tpl$, $tpl$<div style="font-family:Arial,sans-serif;font-size:13px;color:#212529">
<table border="1" cellpadding="5" cellspacing="0" style="border-collapse:collapse;border-color:#dee2e6;font-size:12px;font-family:Arial,sans-serif;width:100%">
<thead><tr style="height:50px;background-color:#f99d39;font-size:16px"><th>No</th><th>Date</th><th>Channel Partner</th><th>Member Id</th><th>Company Name</th><th>Product Purchased</th><th>Order Type</th><th>Contract No</th><th>Contract Amount</th><th>PayPal Account</th><th>PayPal Amount</th><th>Attach</th></tr></thead>
<tbody>{{#each rows}}<tr><td>{{@index}}</td><td>{{date}}</td><td>{{channelPartner}}</td><td>{{memberId}}</td><td>{{company}}</td><td>{{product}}</td><td>{{orderType}}</td><td>{{contractNo}}</td><td>{{contractAmount}}</td><td>{{#each buyers}}<span>{{paypalEmail}}<br></span>{{/each}}</td><td>{{#each buyers}}<span>{{dollars}}<br></span>{{/each}}</td><td>{{#each buyers}}{{#if screenshotUrl}}<a href="{{screenshotUrl}}"><img src="{{screenshotUrl}}" width="50" height="50" style="border-radius:50%" alt="screenshot"></a><br>{{/if}}{{/each}}</td></tr>{{/each}}</tbody>
</table>
</div>$tpl$
   WHERE NOT EXISTS (SELECT 1 FROM drm.email_templates WHERE job_type = 'alibaba_temp_payment' AND name = $tpl$Alibaba payment confirmation (user)$tpl$)
  RETURNING id)
INSERT INTO migration_meta.seeded_email_templates (id) SELECT id FROM ins;
WITH ins AS (
  INSERT INTO drm.email_templates (name, audience, job_type, subject, body_html)
  SELECT $tpl$Daily activity report (management)$tpl$, 'management', 'sales_daily_activity', $tpl$Daily Report - {{report.branch}} {{report.team}} - {{report.date}}$tpl$, $tpl$<div style="font-family:Arial,sans-serif;font-size:13px;color:#1f2937">
<h2 style="margin:0 0 4px">{{report.branch}} {{report.team}} - Daily Report</h2>
<p style="margin:0 0 12px;color:#6b7280">{{report.date}} &middot; {{totals.active}} of {{totals.executives}} executives active &middot; {{totals.followups}} follow-ups &middot; {{totals.minutes}} minutes</p>
<table cellpadding="6" cellspacing="0" border="1" style="border-collapse:collapse;border-color:#e5e7eb;font-size:12px">
<tr style="background:#f1f5f9"><th align="left">Name</th>{{#each methods}}<th>{{name}}<br><span style="font-weight:normal;color:#6b7280">target {{target}}</span></th>{{/each}}<th>Total</th><th>Minutes</th></tr>
{{#each rows}}<tr><td>{{name}}</td>{{#each cells}}<td align="center">{{actual}} <span style="color:#6b7280">({{percent}}%)</span></td>{{/each}}<td align="center"><b>{{total}}</b></td><td align="center">{{minutes}}</td></tr>{{/each}}
<tr style="background:#f8fafc;font-weight:bold"><td>Total</td>{{#each totals.cells}}<td align="center">{{actual}} / {{target}} ({{percent}}%)</td>{{/each}}<td align="center">{{totals.followups}}</td><td align="center">{{totals.minutes}}</td></tr>
</table>
<p style="color:#9ca3af;font-size:11px;margin-top:12px">Sent automatically by Web Excels DRM.</p>
</div>$tpl$
   WHERE NOT EXISTS (SELECT 1 FROM drm.email_templates WHERE job_type = 'sales_daily_activity' AND name = $tpl$Daily activity report (management)$tpl$)
  RETURNING id)
INSERT INTO migration_meta.seeded_email_templates (id) SELECT id FROM ins;
COMMIT;
