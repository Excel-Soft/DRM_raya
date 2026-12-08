// GENERATED from the old DRM email files (emails/*.php) - templates for Scheduled Jobs.
// Subjects, wording and table columns follow the old emails. Sample data is made up.
export const OLD_EMAIL_DEFS = [
 {
  "key": "pp_daily_tasks",
  "label": "P&P daily task report",
  "description": "Every task on Product Posting department projects that was worked on today, with the employee's login time, free time, status and time spent.",
  "audience": "management",
  "replaces": "dailytaskemail_posting_dep.php (daily 17:00)",
  "defaultCron": "0 17 * * *",
  "defaultName": "Daily Task Report PP",
  "options": [],
  "variables": [
   {
    "name": "report.date",
    "description": "Report date, e.g. 04 Dec 2026"
   },
   {
    "name": "department.name",
    "description": "Department name (Product Posting)"
   },
   {
    "name": "tasks",
    "description": "Tasks updated today: {{employeeName}}, {{loginTime}}, {{company}}, {{project}}, {{taskName}}, {{detail}}, {{freeTime}}, {{allotted}} (h:m), {{status}}, {{runTime}}, {{totalSpent}}"
   }
  ],
  "templateName": "Daily Task Report PP (management)",
  "subject": "Daily Task Report PP",
  "body": "<div style=\"font-family:Arial,sans-serif;font-size:13px;color:#1f2937\">\n<p style=\"margin:0 0 10px;color:#6b7280\">{{department.name}} &middot; {{report.date}}</p>\n<table border=\"1\" cellpadding=\"6\" cellspacing=\"0\" style=\"border-collapse:collapse;border-color:#d1d5db;font-size:12px;width:100%\">\n<thead><tr style=\"background:#f1f5f9\"><th align=\"left\">Name</th><th align=\"left\">Company</th><th align=\"left\">Project</th><th align=\"left\">Free</th><th align=\"left\">Task</th><th align=\"left\">Status</th><th align=\"left\">Run</th><th align=\"left\">Spent</th></tr></thead>\n<tbody>\n{{#each tasks}}<tr style=\"vertical-align:middle\">\n<td><h5 style=\"font-size:12px;margin:0\">{{employeeName}}</h5><p style=\"margin:4px 0 0;color:#6b7280\">{{loginTime}}</p></td>\n<td>{{company}}</td>\n<td>{{project}}<p style=\"color:#6b7280;margin:4px 0 0\"><b>Task:</b> {{taskName}}</p><p style=\"color:#6b7280;margin:2px 0 0\"><b>Detail:</b> {{detail}}</p></td>\n<td>{{freeTime}}</td>\n<td>{{allotted}}</td>\n<td>{{status}}</td>\n<td><span style=\"background:#e5e7eb;color:#374151;border-radius:10px;padding:2px 8px;font-size:11px\">{{runTime}}</span></td>\n<td>{{totalSpent}}</td>\n</tr>{{else}}<tr><td colspan=\"8\" align=\"center\" style=\"color:#6b7280\">No tasks were worked on today.</td></tr>{{/each}}\n</tbody>\n</table>\n<p style=\"color:#9ca3af;font-size:11px;margin-top:12px\">Sent automatically by Web Excels DRM.</p>\n</div>",
  "sample": {
   "report": {
    "date": "04 Dec 2026"
   },
   "department": {
    "name": "Product Posting"
   },
   "tasks": [
    {
     "employeeName": "Hina Akram",
     "loginTime": "09:04 AM",
     "company": "Bright Leather Co.",
     "project": "Product Posting (100 Products)",
     "taskName": "Upload product photos",
     "detail": "Batch 2 of catalogue",
     "freeTime": "00:35",
     "allotted": "2:30",
     "status": "Working",
     "runTime": "1:12:40",
     "totalSpent": "1:12"
    },
    {
     "employeeName": "Usman Tariq",
     "loginTime": "09:15 AM",
     "company": "Sialkot Sports Wear",
     "project": "Alibaba Store Posting",
     "taskName": "Write product titles",
     "detail": "Gloves category",
     "freeTime": "01:10",
     "allotted": "1:0",
     "status": "End",
     "runTime": "0:58:12",
     "totalSpent": "0:58"
    },
    {
     "employeeName": "Areeba Noor",
     "loginTime": "09:31 AM",
     "company": "Prime Surgical",
     "project": "Product Posting (50 Products)",
     "taskName": "Keyword research",
     "detail": "Surgical scissors",
     "freeTime": "00:20",
     "allotted": "1:30",
     "status": "Stop",
     "runTime": "0:40:05",
     "totalSpent": "1:05"
    }
   ]
  }
 },
 {
  "key": "project_delay_notice",
  "label": "Project delay notice",
  "description": "Department projects whose deadline is 1 to 3 days away and that the department has not finished yet.",
  "audience": "management",
  "replaces": "project_delay.php (daily 05:30, D&D) and project_delay_posting.php (daily 05:15, P&P)",
  "defaultCron": "30 5 * * *",
  "defaultName": "Project Delay Notice",
  "options": [
   {
    "key": "department",
    "label": "Department",
    "type": "select",
    "choices": [
     {
      "value": "dd",
      "label": "D&D (Development & Design)"
     },
     {
      "value": "pp",
      "label": "P&P (Product Posting)"
     }
    ],
    "default": "dd"
   }
  ],
  "variables": [
   {
    "name": "report.date",
    "description": "Date the update is promised for (today), e.g. 04 Dec 2026"
   },
   {
    "name": "department.name",
    "description": "Department name, e.g. D&D or P&P"
   },
   {
    "name": "projects",
    "description": "Projects due in 1-3 days and still pending: {{company}}, {{project}}, {{deadline}} (dd-mm-yyyy)"
   }
  ],
  "templateName": "Project Delay Notice (management)",
  "subject": "Project Delay Notice",
  "body": "<div style=\"font-family:Arial,sans-serif;font-size:13px;color:#1f2937\">\n<p style=\"margin:0 0 10px\">Dear Team,<br>\nI regret to inform you that our projects is facing unexpected delays due to unforeseen challenges.<br> We are actively working to resolve the issues and will provide a detailed update on <b>{{report.date}}</b>.</p>\n<p style=\"margin:0 0 8px;color:#6b7280\">Department: {{department.name}}</p>\n<table border=\"1\" cellpadding=\"6\" cellspacing=\"0\" style=\"border-collapse:collapse;border-color:#d1d5db;font-size:12px\">\n<thead><tr style=\"background:#f1f5f9\"><th align=\"left\">Company</th><th align=\"left\">Project</th><th align=\"left\">Dead Line</th></tr></thead>\n<tbody>\n{{#each projects}}<tr><td>&nbsp;&nbsp;<b>{{company}}</b>&nbsp;&nbsp;</td><td>&nbsp;&nbsp;{{project}}&nbsp;&nbsp;</td><td>&nbsp;&nbsp;{{deadline}}&nbsp;&nbsp;</td></tr>{{else}}<tr><td colspan=\"3\" align=\"center\" style=\"color:#6b7280\">No projects are near their deadline.</td></tr>{{/each}}\n</tbody>\n</table>\n<p style=\"margin:12px 0 0\">Thank you for your understanding.</p>\n<p style=\"color:#9ca3af;font-size:11px;margin-top:12px\">Sent automatically by Web Excels DRM.</p>\n</div>",
  "sample": {
   "report": {
    "date": "04 Dec 2026"
   },
   "department": {
    "name": "D&D"
   },
   "projects": [
    {
     "company": "Bright Leather Co.",
     "project": "Dynamic Website",
     "deadline": "06-12-2026"
    },
    {
     "company": "Prime Surgical",
     "project": "Logo Design",
     "deadline": "05-12-2026"
    },
    {
     "company": "Sialkot Sports Wear",
     "project": "E-commerce Website",
     "deadline": "07-12-2026"
    }
   ]
  }
 },
 {
  "key": "department_daily_dashboard",
  "label": "Department daily project dashboard",
  "description": "End-of-day PMS dashboard for one department: delays, attendance, received, approvals, running, QA, completed projects and complaints for today.",
  "audience": "management",
  "replaces": "overall_dev_dep_report.php (Mon-Sat 17:32, D&D) and overall_posting_dep_report.php (Mon-Sat 17:35, P&P)",
  "defaultCron": "32 17 * * 1-6",
  "defaultName": "Daily Project Report",
  "options": [
   {
    "key": "department",
    "label": "Department",
    "type": "select",
    "choices": [
     {
      "value": "dd",
      "label": "D&D (Development & Design)"
     },
     {
      "value": "pp",
      "label": "P&P (Product Posting)"
     }
    ],
    "default": "dd"
   }
  ],
  "variables": [
   {
    "name": "report.date",
    "description": "Report date, e.g. 04 Dec 2026"
   },
   {
    "name": "department.name",
    "description": "Department short name used in the subject, e.g. D&D or P&P"
   },
   {
    "name": "sections",
    "description": "The 12 dashboard sections in order (Delay Projects, Drm Attendance Report, Total Recieved, Total Un-Approved, Total Approved, Total Running, QA Recieved, QA Approved, QA Reject / Changing, Total Completed Projects, Total Compliant, Resolved Compliant). Each: {{title}}, {{count}}, {{isAlert}} (true = red header), {{#each columns}} {{name}}, {{#each rows}} with {{isGroup}} + {{groupLabel}} (project group heading in Running) or {{#each cells}} {{value}} (first cell is the S.No)"
   }
  ],
  "templateName": "Daily Project Report (management)",
  "subject": "Daily Project Report {{department.name}}",
  "body": "<div style=\"font-family:Arial,sans-serif;font-size:13px;color:#1f2937;padding:10px\">\n<p style=\"margin:0 0 10px;color:#6b7280\">{{department.name}} &middot; {{report.date}}</p>\n{{#each sections}}<div style=\"display:inline-block;vertical-align:top;width:48%;min-width:320px;margin:0 1% 12px 0\">\n<table style=\"border-collapse:collapse;width:100%\">\n<tr><td colspan=\"5\" style=\"background-color:{{#if isAlert}}#FF0000{{else}}#018b4d{{/if}};color:white;font-size:16px;text-align:center;padding:10px\">{{title}} ({{count}})</td></tr>\n<tr>{{#each columns}}<th style=\"padding:5px 8px;font-weight:600;border:1px solid gainsboro;font-size:14px;text-align:left;background-color:#eee\">{{name}}</th>{{/each}}</tr>\n<tbody>\n{{#each rows}}{{#if isGroup}}<tr><th style=\"border:1px solid gainsboro\"></th><th colspan=\"4\" style=\"padding:5px 8px;border:1px solid gainsboro;text-align:left;color:#0aa2c0;font-size:13px\">{{groupLabel}}</th></tr>{{else}}<tr>{{#each cells}}<td style=\"font-size:13px;padding:5px 8px;border:1px solid gainsboro;font-weight:500;text-align:left;white-space:nowrap\">{{value}}</td>{{/each}}</tr>{{/if}}{{else}}<tr><td colspan=\"5\" style=\"font-size:13px;padding:5px 8px;border:1px solid gainsboro;color:#6b7280;text-align:center\">No records</td></tr>{{/each}}\n</tbody>\n</table>\n</div>{{/each}}\n<p style=\"color:#9ca3af;font-size:11px;margin-top:12px\">Sent automatically by Web Excels DRM.</p>\n</div>",
  "sample": {
   "report": {
    "date": "04 Dec 2026"
   },
   "department": {
    "name": "D&D"
   },
   "sections": [
    {
     "title": "Delay Projects",
     "count": 2,
     "isAlert": true,
     "columns": [
      {
       "name": "S.No"
      },
      {
       "name": "Company Name"
      },
      {
       "name": "Project"
      },
      {
       "name": "Date"
      }
     ],
     "rows": [
      {
       "isGroup": false,
       "groupLabel": "",
       "cells": [
        {
         "value": "1"
        },
        {
         "value": "Bright Leather Co."
        },
        {
         "value": "Dynamic Website"
        },
        {
         "value": "01-12-2026"
        }
       ]
      },
      {
       "isGroup": false,
       "groupLabel": "",
       "cells": [
        {
         "value": "2"
        },
        {
         "value": "Prime Surgical"
        },
        {
         "value": "Logo Design"
        },
        {
         "value": "02-12-2026"
        }
       ]
      }
     ]
    },
    {
     "title": "Drm Attendance Report",
     "count": 2,
     "isAlert": false,
     "columns": [
      {
       "name": "S.No"
      },
      {
       "name": "Name"
      },
      {
       "name": "Date"
      }
     ],
     "rows": [
      {
       "isGroup": false,
       "groupLabel": "",
       "cells": [
        {
         "value": "1"
        },
        {
         "value": "Hamza Iqbal"
        },
        {
         "value": "04-12-2026 09:02 AM"
        }
       ]
      },
      {
       "isGroup": false,
       "groupLabel": "",
       "cells": [
        {
         "value": "2"
        },
        {
         "value": "Maryam Saleem"
        },
        {
         "value": "04-12-2026 09:20 AM"
        }
       ]
      }
     ]
    },
    {
     "title": "Total Recieved",
     "count": 1,
     "isAlert": false,
     "columns": [
      {
       "name": "S.No"
      },
      {
       "name": "Company Name"
      },
      {
       "name": "Project"
      },
      {
       "name": "Date"
      }
     ],
     "rows": [
      {
       "isGroup": false,
       "groupLabel": "",
       "cells": [
        {
         "value": "1"
        },
        {
         "value": "Sialkot Sports Wear"
        },
        {
         "value": "E-commerce Website"
        },
        {
         "value": "04-12-2026 11:15 AM"
        }
       ]
      }
     ]
    },
    {
     "title": "Total Un-Approved",
     "count": 1,
     "isAlert": false,
     "columns": [
      {
       "name": "S.No"
      },
      {
       "name": "Company Name"
      },
      {
       "name": "Project"
      },
      {
       "name": "Date"
      }
     ],
     "rows": [
      {
       "isGroup": false,
       "groupLabel": "",
       "cells": [
        {
         "value": "1"
        },
        {
         "value": "Sialkot Sports Wear"
        },
        {
         "value": "E-commerce Website"
        },
        {
         "value": "04-12-2026"
        }
       ]
      }
     ]
    },
    {
     "title": "Total Approved",
     "count": 1,
     "isAlert": false,
     "columns": [
      {
       "name": "S.No"
      },
      {
       "name": "Company Name"
      },
      {
       "name": "Project"
      },
      {
       "name": "Date"
      }
     ],
     "rows": [
      {
       "isGroup": false,
       "groupLabel": "",
       "cells": [
        {
         "value": "1"
        },
        {
         "value": "Bright Leather Co."
        },
        {
         "value": "Dynamic Website"
        },
        {
         "value": "04-12-2026"
        }
       ]
      }
     ]
    },
    {
     "title": "Total Running",
     "count": 3,
     "isAlert": false,
     "columns": [
      {
       "name": "S.No"
      },
      {
       "name": "Company Name"
      },
      {
       "name": "Project"
      },
      {
       "name": "Date"
      }
     ],
     "rows": [
      {
       "isGroup": true,
       "groupLabel": "DYNAMIC WEBSITE (2)",
       "cells": []
      },
      {
       "isGroup": false,
       "groupLabel": "",
       "cells": [
        {
         "value": "1"
        },
        {
         "value": "Bright Leather Co."
        },
        {
         "value": "Dynamic Website"
        },
        {
         "value": "04-12-2026"
        }
       ]
      },
      {
       "isGroup": false,
       "groupLabel": "",
       "cells": [
        {
         "value": "2"
        },
        {
         "value": "Royal Textiles"
        },
        {
         "value": "Dynamic Website"
        },
        {
         "value": "04-12-2026"
        }
       ]
      },
      {
       "isGroup": true,
       "groupLabel": "LOGO DESIGN (1)",
       "cells": []
      },
      {
       "isGroup": false,
       "groupLabel": "",
       "cells": [
        {
         "value": "3"
        },
        {
         "value": "Prime Surgical"
        },
        {
         "value": "Logo Design"
        },
        {
         "value": "04-12-2026"
        }
       ]
      }
     ]
    },
    {
     "title": "QA Recieved",
     "count": 1,
     "isAlert": false,
     "columns": [
      {
       "name": "S.No"
      },
      {
       "name": "Company Name"
      },
      {
       "name": "Project"
      },
      {
       "name": "Date"
      }
     ],
     "rows": [
      {
       "isGroup": false,
       "groupLabel": "",
       "cells": [
        {
         "value": "1"
        },
        {
         "value": "Royal Textiles"
        },
        {
         "value": "Dynamic Website"
        },
        {
         "value": "04-12-2026"
        }
       ]
      }
     ]
    },
    {
     "title": "QA Approved",
     "count": 1,
     "isAlert": false,
     "columns": [
      {
       "name": "S.No"
      },
      {
       "name": "Company Name"
      },
      {
       "name": "Project"
      },
      {
       "name": "Date"
      }
     ],
     "rows": [
      {
       "isGroup": false,
       "groupLabel": "",
       "cells": [
        {
         "value": "1"
        },
        {
         "value": "Royal Textiles"
        },
        {
         "value": "Dynamic Website"
        },
        {
         "value": "04-12-2026"
        }
       ]
      }
     ]
    },
    {
     "title": "QA Reject / Changing",
     "count": 0,
     "isAlert": false,
     "columns": [
      {
       "name": "S.No"
      },
      {
       "name": "Company Name"
      },
      {
       "name": "Project"
      },
      {
       "name": "Date"
      }
     ],
     "rows": []
    },
    {
     "title": "Total Completed Projects",
     "count": 1,
     "isAlert": false,
     "columns": [
      {
       "name": "S.No"
      },
      {
       "name": "Company Name"
      },
      {
       "name": "Project"
      },
      {
       "name": "Date"
      }
     ],
     "rows": [
      {
       "isGroup": false,
       "groupLabel": "",
       "cells": [
        {
         "value": "1"
        },
        {
         "value": "Green Valley Foods"
        },
        {
         "value": "Static Website"
        },
        {
         "value": "03-12-2026"
        },
        {
         "value": "04-12-2026"
        }
       ]
      }
     ]
    },
    {
     "title": "Total Compliant",
     "count": 1,
     "isAlert": false,
     "columns": [
      {
       "name": "S.No"
      },
      {
       "name": "Company Name"
      },
      {
       "name": "Project"
      },
      {
       "name": "Date"
      }
     ],
     "rows": [
      {
       "isGroup": false,
       "groupLabel": "",
       "cells": [
        {
         "value": "1"
        },
        {
         "value": "Prime Surgical"
        },
        {
         "value": "High"
        },
        {
         "value": "04-12-2026"
        }
       ]
      }
     ]
    },
    {
     "title": "Resolved Compliant",
     "count": 1,
     "isAlert": false,
     "columns": [
      {
       "name": "S.No"
      },
      {
       "name": "Company Name"
      },
      {
       "name": "Project"
      },
      {
       "name": "Date"
      }
     ],
     "rows": [
      {
       "isGroup": false,
       "groupLabel": "",
       "cells": [
        {
         "value": "1"
        },
        {
         "value": "Bright Leather Co."
        },
        {
         "value": "Medium"
        },
        {
         "value": "04-12-2026"
        }
       ]
      }
     ]
    }
   ]
  }
 },
 {
  "key": "overall_project_delay",
  "label": "Overall project delay alert (CEO)",
  "description": "Projects created in the last 3 months that are delayed at any stage (HOD, VAS documents, department approval/assignment, task start, QA, verification or deadline).",
  "audience": "management",
  "replaces": "overallprojectdelay.php (crontab '0,17 0,17 1 * 1-6' fired up to 4 times a day; now once a day)",
  "defaultCron": "0 17 * * 1-6",
  "defaultName": "Overall Project Delay Report",
  "options": [],
  "variables": [
   {
    "name": "report.date",
    "description": "Report date, e.g. 04-Dec-2026"
   },
   {
    "name": "delayed.count",
    "description": "Number of delayed projects"
   },
   {
    "name": "stageCounts.hod",
    "description": "Projects delayed at HOD approval"
   },
   {
    "name": "stageCounts.vasDocs",
    "description": "Projects delayed at VAS documents"
   },
   {
    "name": "stageCounts.depApp",
    "description": "Projects delayed at department approval"
   },
   {
    "name": "stageCounts.notAssigned",
    "description": "Projects not assigned by the department in time"
   },
   {
    "name": "stageCounts.notStarted",
    "description": "Projects whose task was not started in time"
   },
   {
    "name": "stageCounts.qaPending",
    "description": "Projects delayed at QA"
   },
   {
    "name": "stageCounts.verification",
    "description": "Projects delayed at verification"
   },
   {
    "name": "stageCounts.deadline",
    "description": "Projects past their project deadline"
   },
   {
    "name": "projects",
    "description": "Delayed projects: {{createdDate}}, {{company}}, {{project}}, {{department}}, {{#each delays}} {{stage}} {{days}} {{/each}}"
   }
  ],
  "templateName": "Project Delay Report - CEO (management)",
  "subject": "URGENT: {{delayed.count}} Projects Delayed - Action Required - {{report.date}}",
  "body": "<div style=\"font-family:Arial,sans-serif;font-size:14px;background-color:#f3f4f6;padding:15px\">\n<div style=\"background-color:#ffffff;padding:20px;border-radius:8px\">\n<div style=\"text-align:center;margin-bottom:20px\"><h1 style=\"color:#48aa4d;margin:0;font-size:24px\">Project Delay Report</h1><p style=\"color:#6c757d;margin:5px 0\">Date: {{report.date}}</p></div>\n<div style=\"background-color:#fff3cd;padding:12px;border-radius:5px;margin-bottom:20px;border-left:4px solid #ffc107\"><h3 style=\"margin:0;color:#856404;font-size:16px\">Critical Alert</h3></div>\n<table width=\"100%\" cellpadding=\"8\" cellspacing=\"0\" style=\"background-color:#f8f9fa;border-radius:5px;margin:15px 0;text-align:center\">\n<tr>\n<td><div style=\"font-size:18px;font-weight:bold;color:#28a745\">{{stageCounts.hod}}</div><div style=\"font-size:11px;color:#6c757d\">HOD</div></td>\n<td><div style=\"font-size:18px;font-weight:bold;color:#28a745\">{{stageCounts.vasDocs}}</div><div style=\"font-size:11px;color:#6c757d\">VAS Docs</div></td>\n<td><div style=\"font-size:18px;font-weight:bold;color:#28a745\">{{stageCounts.depApp}}</div><div style=\"font-size:11px;color:#6c757d\">Dep App</div></td>\n<td><div style=\"font-size:18px;font-weight:bold;color:#28a745\">{{stageCounts.notAssigned}}</div><div style=\"font-size:11px;color:#6c757d\">Not Assigned</div></td>\n<td><div style=\"font-size:18px;font-weight:bold;color:#28a745\">{{stageCounts.notStarted}}</div><div style=\"font-size:11px;color:#6c757d\">Not Started</div></td>\n<td><div style=\"font-size:18px;font-weight:bold;color:#28a745\">{{stageCounts.qaPending}}</div><div style=\"font-size:11px;color:#6c757d\">QA Pending</div></td>\n<td><div style=\"font-size:18px;font-weight:bold;color:#28a745\">{{stageCounts.verification}}</div><div style=\"font-size:11px;color:#6c757d\">Verification</div></td>\n<td><div style=\"font-size:18px;font-weight:bold;color:#28a745\">{{stageCounts.deadline}}</div><div style=\"font-size:11px;color:#6c757d\">Deadline</div></td>\n</tr>\n</table>\n<table width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" style=\"border-collapse:collapse;font-size:12px;margin-bottom:20px\">\n<thead><tr>\n<th style=\"background-color:#48aa4d;color:white;padding:8px;text-align:left;white-space:nowrap\">Project Created Date</th>\n<th style=\"background-color:#48aa4d;color:white;padding:8px;text-align:left;white-space:nowrap\">Company</th>\n<th style=\"background-color:#48aa4d;color:white;padding:8px;text-align:left;white-space:nowrap\">Project ID</th>\n<th style=\"background-color:#48aa4d;color:white;padding:8px;text-align:left;white-space:nowrap\">Project Name</th>\n<th style=\"background-color:#48aa4d;color:white;padding:8px;text-align:left;white-space:nowrap\">Department</th>\n<th style=\"background-color:#48aa4d;color:white;padding:8px;text-align:left;white-space:nowrap\">Delayed Stages</th>\n</tr></thead>\n<tbody>\n{{#each projects}}<tr>\n<td style=\"padding:6px 8px;border-bottom:1px solid #e9ecef;vertical-align:top\">{{createdDate}}</td>\n<td style=\"padding:6px 8px;border-bottom:1px solid #e9ecef;vertical-align:top;font-weight:500\">{{company}}</td>\n<td style=\"padding:6px 8px;border-bottom:1px solid #e9ecef;vertical-align:top\">{{@index}}</td>\n<td style=\"padding:6px 8px;border-bottom:1px solid #e9ecef;vertical-align:top\">{{project}}</td>\n<td style=\"padding:6px 8px;border-bottom:1px solid #e9ecef;vertical-align:top\">{{department}}</td>\n<td style=\"padding:6px 8px;border-bottom:1px solid #e9ecef;vertical-align:top\">{{#each delays}}<span style=\"background-color:#28a745;color:white;padding:2px 6px;border-radius:12px;font-size:10px;margin:1px;display:inline-block\">{{stage}}: {{days}}d</span> {{/each}}</td>\n</tr>{{/each}}\n</tbody>\n</table>\n<div style=\"margin-top:20px;padding-top:15px;border-top:2px solid #e9ecef;text-align:center;color:#6c757d\">\n<p><strong>Action Required:</strong> Please review these delayed projects immediately and take corrective measures.</p>\n<p style=\"font-size:12px\">Automated Report | Web Excels Project Management System | Generated: {{report.date}}</p>\n</div>\n</div>\n</div>",
  "sample": {
   "report": {
    "date": "04-Dec-2026"
   },
   "delayed": {
    "count": 3
   },
   "stageCounts": {
    "hod": 1,
    "vasDocs": 1,
    "depApp": 0,
    "notAssigned": 1,
    "notStarted": 1,
    "qaPending": 1,
    "verification": 0,
    "deadline": 2
   },
   "projects": [
    {
     "createdDate": "12-10-2026",
     "company": "Bright Leather Co.",
     "project": "Dynamic Website",
     "department": "D&D",
     "delays": [
      {
       "stage": "Task Not Started",
       "days": 4
      },
      {
       "stage": "Project Deadline",
       "days": 9
      }
     ]
    },
    {
     "createdDate": "02-11-2026",
     "company": "Prime Surgical",
     "project": "Product Posting (50 Products)",
     "department": "P&P",
     "delays": [
      {
       "stage": "HOD Approval",
       "days": 2
      },
      {
       "stage": "VAS Documents",
       "days": 6
      }
     ]
    },
    {
     "createdDate": "20-11-2026",
     "company": "Royal Textiles",
     "project": "Logo Design",
     "department": "D&D",
     "delays": [
      {
       "stage": "Department Not Assigned",
       "days": 3
      },
      {
       "stage": "QA Pending",
       "days": 1
      },
      {
       "stage": "Project Deadline",
       "days": 2
      }
     ]
    }
   ]
  }
 },
 {
  "key": "dd_free_task_report",
  "label": "D&D daily task & free time report",
  "description": "Per D&D employee: today's assigned tasks, task status counts, assigned and spent time, and free (unassigned) time since login.",
  "audience": "management",
  "replaces": "autotaskmail.php (daily 09:00, 'Free task Email')",
  "defaultCron": "0 9 * * *",
  "defaultName": "Daily D&D Department Task Report",
  "options": [],
  "variables": [
   {
    "name": "report.date",
    "description": "Report date, e.g. December 04, 2026"
   },
   {
    "name": "summary.activeUsers",
    "description": "Employees with tasks today"
   },
   {
    "name": "summary.totalTaskTime",
    "description": "Total assigned task time, hh:mm"
   },
   {
    "name": "summary.totalFreeTime",
    "description": "Total free time of all employees, hh:mm"
   },
   {
    "name": "employees",
    "description": "One per employee: {{name}}, {{email}}, {{loginTime}}, {{taskCount}}, {{doneCount}}, {{workingCount}}, {{pendingCount}}, {{assigned}} (hh:mm), {{#each timespents}} {{value}} {{/each}} (raw total time spent per task), {{freeTime}} (hh:mm), {{isHigh}} (free > 3h, red), {{isMedium}} (free > 2h, orange), {{#each projects}} {{name}} {{/each}} (first 2 'Company - Project'), {{moreProjects}} (count of further projects, 0 if none)"
   }
  ],
  "templateName": "Daily D&D Department Task Report (management)",
  "subject": "Daily D&D Department Task Report - {{report.date}}",
  "body": "<div style=\"font-family:Arial,sans-serif;font-size:13px\">\n<div style=\"background-color:#3bac79;color:white;padding:15px\">\n<h3 style=\"margin:0\">Daily Task D&amp;D Department Report - {{report.date}}</h3>\n<div style=\"margin-top:10px\">\n<div><strong>Total Active Users:</strong> {{summary.activeUsers}}</div>\n<div><strong>Total Task Time:</strong> {{summary.totalTaskTime}}</div>\n<div><strong>Total Free Time:</strong> {{summary.totalFreeTime}}</div>\n</div>\n</div>\n<table border=\"1\" cellspacing=\"0\" cellpadding=\"8\" style=\"width:100%;font-size:12px;border-collapse:collapse\">\n<thead style=\"background-color:#34495e;color:white\"><tr><th>Employee</th><th>Login Time</th><th>Total Tasks</th><th>Task Status</th><th>Assigned Time</th><th>Total Timespent</th><th>Free Time</th><th>Projects</th></tr></thead>\n<tbody>\n{{#each employees}}<tr>\n<td><strong>{{name}}</strong><br><small>{{email}}</small></td>\n<td style=\"text-align:center\">{{loginTime}}</td>\n<td style=\"text-align:center\">{{taskCount}}</td>\n<td style=\"text-align:center\"><div style=\"color:#27ae60\"><strong>{{doneCount}}</strong> Done</div><div style=\"color:#f39c12\"><strong>{{workingCount}}</strong> Working</div><div style=\"color:#95a5a6\"><strong>{{pendingCount}}</strong> Pending</div></td>\n<td style=\"text-align:center\">{{assigned}}</td>\n<td style=\"text-align:center\">{{#each timespents}}{{value}}<br>{{else}}0{{/each}}</td>\n{{#if isHigh}}<td style=\"text-align:center;color:#e74c3c\">{{freeTime}} (HIGH)</td>{{else}}{{#if isMedium}}<td style=\"text-align:center;color:#f39c12\">{{freeTime}} (MEDIUM)</td>{{else}}<td style=\"text-align:center;color:#27ae60\">{{freeTime}}</td>{{/if}}{{/if}}\n<td>{{#each projects}}{{name}}<br>{{/each}}{{#if moreProjects}}<small style=\"color:#666\">+{{moreProjects}} more</small>{{/if}}</td>\n</tr>{{else}}<tr><td colspan=\"8\" align=\"center\">No D&amp;D Department tasks found for today.</td></tr>{{/each}}\n</tbody>\n</table>\n<p style=\"color:#9ca3af;font-size:11px;margin-top:12px\">Sent automatically by Web Excels DRM.</p>\n</div>",
  "sample": {
   "report": {
    "date": "December 04, 2026"
   },
   "summary": {
    "activeUsers": 3,
    "totalTaskTime": "18:30",
    "totalFreeTime": "05:40"
   },
   "employees": [
    {
     "name": "Hamza Iqbal",
     "email": "hamza@example.com",
     "loginTime": "09:02 AM",
     "taskCount": 3,
     "doneCount": 1,
     "workingCount": 1,
     "pendingCount": 1,
     "assigned": "07:00",
     "timespents": [
      {
       "value": "2:15:10"
      },
      {
       "value": "1:05:00"
      }
     ],
     "freeTime": "00:45",
     "isHigh": false,
     "isMedium": false,
     "projects": [
      {
       "name": "Bright Leather Co. - Dynamic Website"
      },
      {
       "name": "Royal Textiles - Logo Design"
      }
     ],
     "moreProjects": 1
    },
    {
     "name": "Maryam Saleem",
     "email": "maryam@example.com",
     "loginTime": "09:20 AM",
     "taskCount": 2,
     "doneCount": 0,
     "workingCount": 1,
     "pendingCount": 1,
     "assigned": "05:30",
     "timespents": [
      {
       "value": "0:40:00"
      }
     ],
     "freeTime": "02:15",
     "isHigh": false,
     "isMedium": true,
     "projects": [
      {
       "name": "Prime Surgical - E-commerce Website"
      }
     ],
     "moreProjects": 0
    },
    {
     "name": "Bilal Ahmed",
     "email": "bilal@example.com",
     "loginTime": "10:05 AM",
     "taskCount": 1,
     "doneCount": 0,
     "workingCount": 0,
     "pendingCount": 1,
     "assigned": "06:00",
     "timespents": [],
     "freeTime": "03:40",
     "isHigh": true,
     "isMedium": false,
     "projects": [
      {
       "name": "Green Valley Foods - Static Website"
      }
     ],
     "moreProjects": 0
    }
   ]
  }
 },
 {
  "key": "service_daily_activity",
  "label": "Service team daily activity",
  "description": "Today's follow-up activity of each service executive per contact method against the daily target, with minutes spent out of the 8-hour (480 minute) working day.",
  "audience": "management",
  "replaces": "dailytaskemail_ser_dep_sialkot.php (daily 17:05)",
  "defaultCron": "5 17 * * *",
  "defaultName": "Service Daily Report",
  "options": [
   {
    "key": "branch",
    "label": "Branch",
    "type": "select",
    "choices": [
     {
      "value": "Sialkot",
      "label": "Sialkot"
     },
     {
      "value": "Lahore",
      "label": "Lahore"
     },
     {
      "value": "All",
      "label": "All branches"
     }
    ],
    "default": "Sialkot"
   }
  ],
  "variables": [
   {
    "name": "report.date",
    "description": "Report date, e.g. 04 Dec 2026"
   },
   {
    "name": "report.branch",
    "description": "Branch name"
   },
   {
    "name": "workday.hours",
    "description": "Working hours per day (8)"
   },
   {
    "name": "workday.minutes",
    "description": "Working minutes per day (480)"
   },
   {
    "name": "methods",
    "description": "Contact methods in column order: {{name}} (short name, max 16 chars)"
   },
   {
    "name": "rows",
    "description": "One per service executive: {{name}}, {{totalMinutes}}, {{#each cells}} {{target}} {{actual}} {{percent}} {{minutes}} {{/each}} in method order"
   }
  ],
  "templateName": "Service Daily Report (management)",
  "subject": "Daily Report",
  "body": "<div style=\"font-family:Arial,sans-serif;font-size:13px;color:#1f2937\">\n<p style=\"margin:0 0 10px;color:#6b7280\">{{report.branch}} Service &middot; {{report.date}}</p>\n<table border=\"1\" cellpadding=\"4\" cellspacing=\"0\" style=\"border-collapse:collapse;font-size:12px\">\n<thead><tr style=\"border-collapse:collapse\"><th style=\"border-collapse:collapse\">&nbsp;&nbsp; Name &nbsp;&nbsp;</th>{{#each methods}}<th>&nbsp;&nbsp;{{name}}&nbsp;&nbsp;</th>{{/each}}<th>&nbsp;&nbsp; Total Time &nbsp;&nbsp;</th></tr></thead>\n<tbody>\n{{#each rows}}<tr><td>&nbsp;&nbsp;<b>{{name}}</b>&nbsp;&nbsp;</td>{{#each cells}}<td>&nbsp;&nbsp;{{target}}({{actual}}){{percent}}%{{minutes}}&nbsp;&nbsp;</td>{{/each}}<td>&nbsp;&nbsp; W-H {{@root.workday.hours}}({{@root.workday.minutes}} M)  Spent({{totalMinutes}} M) &nbsp;&nbsp;</td></tr>{{/each}}\n</tbody>\n</table>\n<p style=\"color:#9ca3af;font-size:11px;margin-top:12px\">Sent automatically by Web Excels DRM.</p>\n</div>",
  "sample": {
   "report": {
    "date": "04 Dec 2026",
    "branch": "Sialkot"
   },
   "workday": {
    "hours": 8,
    "minutes": 480
   },
   "methods": [
    {
     "name": "Mobile"
    },
    {
     "name": "Whatsapp"
    },
    {
     "name": "E-mail"
    }
   ],
   "rows": [
    {
     "name": "Faisal Mehmood",
     "totalMinutes": 312,
     "cells": [
      {
       "target": 40,
       "actual": 36,
       "percent": 90,
       "minutes": 216
      },
      {
       "target": 30,
       "actual": 24,
       "percent": 80,
       "minutes": 72
      },
      {
       "target": 20,
       "actual": 12,
       "percent": 60,
       "minutes": 24
      }
     ]
    },
    {
     "name": "Nida Javed",
     "totalMinutes": 268,
     "cells": [
      {
       "target": 40,
       "actual": 28,
       "percent": 70,
       "minutes": 168
      },
      {
       "target": 30,
       "actual": 30,
       "percent": 100,
       "minutes": 90
      },
      {
       "target": 20,
       "actual": 5,
       "percent": 25,
       "minutes": 10
      }
     ]
    }
   ]
  }
 },
 {
  "key": "gm_bv_pending",
  "label": "User BV pending (management)",
  "description": "Combined report of GM sales whose user business verification (BV) is still pending more than N days after the AB pay date; one email to management.",
  "audience": "management",
  "replaces": "gm/gm_bv_pending_after_ten_day.php combined report (10:00 AM daily)",
  "defaultCron": "0 10 * * *",
  "defaultName": "User BV pending report",
  "options": [
   {
    "key": "days",
    "label": "Overdue after (days)",
    "type": "number",
    "default": 5
   }
  ],
  "variables": [
   {
    "name": "report.days",
    "description": "Days after AB pay date after which BV counts as overdue (old rule: 5)"
   },
   {
    "name": "rows",
    "description": "One per pending GM: {{company}}, {{package}}, {{method}}, {{person}}, {{personEmail}}, {{payDate}}, {{bvDate}}, {{renewalType}} (Rc/New), {{daysOverdue}}, {{dropout}}, {{createDate}}"
   },
   {
    "name": "totals.count",
    "description": "Total pending records"
   }
  ],
  "templateName": "User BV pending (management)",
  "subject": "⚠️ Warning: User BV Pending - Updated Report",
  "body": "<div style=\"font-family:Arial,sans-serif;font-size:13px;color:#212529\">\n<p>Attention To All Team Members,</p>\n<p>Our updated records indicate companies with pending business verification (BV) that are overdue by more than {{report.days}} days.</p>\n<p>Please take immediate action to complete the BV process for these companies.</p>\n<table border=\"1\" cellpadding=\"5\" cellspacing=\"0\" style=\"border-collapse:collapse;border-color:#dee2e6;font-size:11px;font-family:Arial,sans-serif;width:100%\">\n<thead><tr style=\"background-color:#17a2b8;color:#ffffff\"><th>#</th><th>Company</th><th>Package</th><th>Method</th><th>Person</th><th>User Email</th><th>AB Pay Date</th><th>User BV Date</th><th>Rc/New</th><th>Days Overdue</th><th>Dropout Status</th><th>Create Date</th></tr></thead>\n<tbody>{{#each rows}}<tr><td>{{@index}}</td><td>{{company}}</td><td>{{package}}</td><td>{{method}}</td><td>{{person}}</td><td>{{personEmail}}</td><td>{{payDate}}</td><td>{{bvDate}}</td><td>{{renewalType}}</td><td align=\"center\">{{daysOverdue}}</td><td>{{dropout}}</td><td>{{createDate}}</td></tr>{{/each}}</tbody>\n</table>\n<p>Total Pending Records: <b>{{totals.count}}</b></p>\n<p style=\"margin:12px 0 0\">Thank you for your prompt attention to this matter.</p>\n</div>",
  "sample": {
   "report": {
    "days": 5
   },
   "rows": [
    {
     "company": "Crescent Surgical Co.",
     "package": "Gold",
     "method": "Cash Received",
     "person": "Ali Raza",
     "personEmail": "ali.raza@example.com",
     "payDate": "11-18-2026",
     "bvDate": "0000-00-00",
     "renewalType": "New",
     "daysOverdue": 16,
     "dropout": "N/A",
     "createDate": "2026-11-17 14:22:10"
    },
    {
     "company": "Sialkot Leather Works",
     "package": "Basic",
     "method": "Online Paid",
     "person": "Sana Khan",
     "personEmail": "sana.khan@example.com",
     "payDate": "11-25-2026",
     "bvDate": "",
     "renewalType": "Rc",
     "daysOverdue": 9,
     "dropout": "Basic Drop",
     "createDate": "2026-11-24 11:05:43"
    },
    {
     "company": "Prime Sports Gear",
     "package": "Gold",
     "method": "Cash Received",
     "person": "Ali Raza",
     "personEmail": "ali.raza@example.com",
     "payDate": "11-27-2026",
     "bvDate": "",
     "renewalType": "New",
     "daysOverdue": 7,
     "dropout": "N/A",
     "createDate": "2026-11-26 16:40:00"
    }
   ],
   "totals": {
    "count": 3
   }
  }
 },
 {
  "key": "gm_bv_pending_user",
  "label": "User BV pending (per user)",
  "description": "Per-employee notice listing that user's own companies whose business verification (BV) is overdue; one email per assigned user.",
  "audience": "employee",
  "replaces": "gm/gm_bv_pending_after_ten_day.php individual emails (10:00 AM daily)",
  "defaultCron": "0 10 * * *",
  "defaultName": "User BV pending - personal notice",
  "options": [
   {
    "key": "days",
    "label": "Overdue after (days)",
    "type": "number",
    "default": 5
   }
  ],
  "variables": [
   {
    "name": "employee.name",
    "description": "Recipient user's name"
   },
   {
    "name": "rows",
    "description": "That user's pending companies: {{company}}, {{package}}, {{payDate}}, {{bvDate}}, {{daysOverdue}}, {{dropout}}"
   }
  ],
  "templateName": "User BV pending (employee)",
  "subject": "⚠️ Action Required: Complete Your Business Verification (BV)",
  "body": "<div style=\"font-family:Arial,sans-serif;font-size:13px;color:#212529\">\n<p>Dear {{employee.name}},</p>\n<p>We hope this message finds you well.</p>\n<p>Our records show that you have companies with pending business verification (BV) that require immediate attention. Please complete the BV process for the following companies:</p>\n<table border=\"1\" cellpadding=\"5\" cellspacing=\"0\" style=\"border-collapse:collapse;border-color:#dee2e6;font-size:12px;font-family:Arial,sans-serif;width:100%\">\n<thead><tr style=\"background-color:#dc3545;color:#ffffff\"><th>Company Name</th><th>Package</th><th>AB Pay Date</th><th>User BV Date</th><th>Days Overdue</th><th>Status</th></tr></thead>\n<tbody>{{#each rows}}<tr><td>{{company}}</td><td>{{package}}</td><td>{{payDate}}</td><td>{{bvDate}}</td><td align=\"center\">{{daysOverdue}}</td><td>{{dropout}}</td></tr>{{/each}}</tbody>\n</table>\n<p>Please complete your BV process as soon as possible to avoid any service interruptions.</p>\n<p>If you need assistance, please contact our support team.</p>\n<p>Best regards,<br>WebExcels Team</p>\n</div>",
  "sample": {
   "employee": {
    "name": "Ali Raza"
   },
   "rows": [
    {
     "company": "Crescent Surgical Co.",
     "package": "Gold",
     "payDate": "11-18-2026",
     "bvDate": "0000-00-00",
     "daysOverdue": 16,
     "dropout": "N/A"
    },
    {
     "company": "Prime Sports Gear",
     "package": "Gold",
     "payDate": "11-27-2026",
     "bvDate": "",
     "daysOverdue": 7,
     "dropout": "Standard Drop"
    }
   ]
  }
 },
 {
  "key": "extra_discount_alert",
  "label": "Extra discount vs balance alert",
  "description": "Sent only when unpaid extra discount for the quarter exceeds the available dollar balance or the threshold; lists pending GM rows with extra discount.",
  "audience": "management",
  "replaces": "gm/extra_discount_alert.php (10:15 AM daily)",
  "defaultCron": "15 10 * * *",
  "defaultName": "Extra discount alert",
  "options": [
   {
    "key": "threshold",
    "label": "Balance threshold (USD)",
    "type": "number",
    "default": 10000
   }
  ],
  "variables": [
   {
    "name": "totals.extraDiscountReceived",
    "description": "Extra discount received this quarter (approved by accounts and CEO), formatted, e.g. 1,250.00"
   },
   {
    "name": "report.thresholdText",
    "description": "Balance threshold, formatted, e.g. 10,000"
   },
   {
    "name": "totals.availableBalance",
    "description": "Available dollar balance (current + last quarter), formatted"
   },
   {
    "name": "totals.extraDiscountUnpaid",
    "description": "Unpaid extra discount this quarter, formatted"
   },
   {
    "name": "rows",
    "description": "Pending GMs: {{company}}, {{package}}, {{price}}, {{extraDiscount}}, {{method}}, {{person}}, {{renewalType}} (Rc/New), {{days}}, {{date}}"
   },
   {
    "name": "totals.extraDiscountSum",
    "description": "Sum of extra discount in the listed rows"
   }
  ],
  "templateName": "Extra discount alert (management)",
  "subject": "⚠️ Important Notification: Balance and Discount Thresholds",
  "body": "<div style=\"font-family:Arial,sans-serif;font-size:13px;color:#212529\">\n<p>Attention To All Team Members,</p>\n<p>We would like to inform you that we will send a notification under the following conditions:<br>\n<b>Extra Discount Received</b>: When your balance crosses ${{totals.extraDiscountReceived}} USD.<br>\n<b>Balance Threshold</b>: When your balance crosses ${{report.thresholdText}} USD.<br>\n<b>VM Extra Discount</b>: If the available balance <b>${{totals.availableBalance}} USD</b> is low and any extra discount <b>${{totals.extraDiscountUnpaid}} USD</b> is greater.<br>\nPlease ensure that you regularly monitor your account to stay updated on your balance and potential discounts.</p>\n<table border=\"1\" cellpadding=\"5\" cellspacing=\"0\" style=\"border-collapse:collapse;border-color:#dee2e6;font-size:11px;font-family:Arial,sans-serif;width:100%\">\n<thead><tr style=\"background-color:#17a2b8;color:#ffffff\"><th>#</th><th>Company</th><th>Package</th><th>Price</th><th>Extra Discount</th><th>Method</th><th>Person</th><th>Rc/New</th><th>Days</th><th>Date</th></tr></thead>\n<tbody>{{#each rows}}<tr><td>{{@index}}</td><td>{{company}}</td><td>{{package}}</td><td>{{price}}</td><td>{{extraDiscount}}</td><td>{{method}}</td><td>{{person}}</td><td>{{renewalType}}</td><td align=\"center\">{{days}}</td><td>{{date}}</td></tr>{{/each}}</tbody>\n<tr style=\"font-weight:bold\"><td></td><td>Total</td><td></td><td></td><td>{{totals.extraDiscountSum}}</td><td></td><td></td><td></td><td></td><td></td></tr>\n</table>\n<p style=\"margin:12px 0 0\">Thank you for your prompt attention to this matter.</p>\n</div>",
  "sample": {
   "totals": {
    "extraDiscountReceived": "1,840.00",
    "availableBalance": "6,320.55",
    "extraDiscountUnpaid": "7,105.00",
    "extraDiscountSum": "7,105.00"
   },
   "report": {
    "thresholdText": "10,000"
   },
   "rows": [
    {
     "company": "Crescent Surgical Co.",
     "package": "Gold",
     "price": "2,999",
     "extraDiscount": "450",
     "method": "Cash Received",
     "person": "Ali Raza",
     "renewalType": "New",
     "days": 21,
     "date": "2026-11-13 12:10:00"
    },
    {
     "company": "Al-Noor Textiles",
     "package": "Premium",
     "price": "5,999",
     "extraDiscount": "1,200",
     "method": "Online Paid",
     "person": "Sana Khan",
     "renewalType": "Rc",
     "days": 12,
     "date": "2026-11-22 15:32:18"
    },
    {
     "company": "Prime Sports Gear",
     "package": "Gold",
     "price": "2,999",
     "extraDiscount": "5,455",
     "method": "Cash Received",
     "person": "Usman Tariq",
     "renewalType": "New",
     "days": 4,
     "date": "2026-11-30 10:02:47"
    }
   ]
  }
 },
 {
  "key": "daily_closing",
  "label": "Daily closing (dollar / cash)",
  "description": "Nightly dollar and cash closing snapshot for the current quarter, label/value pairs in the old Daily Closing order; read-only, one email to management.",
  "audience": "management",
  "replaces": "gm/daily_closing_status_update.php (11:15 PM Mon-Sat)",
  "defaultCron": "15 23 * * 1-6",
  "defaultName": "Daily closing",
  "options": [],
  "variables": [
   {
    "name": "period.start",
    "description": "Quarter start date (YYYY-MM-DD)"
   },
   {
    "name": "period.end",
    "description": "Quarter end date (YYYY-MM-DD)"
   },
   {
    "name": "rows",
    "description": "14 rows in old order, each pairing a dollar and a cash figure: {{label}}, {{value}} (dollar side, formatted with $), {{cashLabel}}, {{cashValue}} (cash side, formatted with PKR). Order: Total Available Balance/In Hand Cash, Current Quarter/Full Cash, Last Quarter/Full Payment, Required To Pay/Full Online Paid, Gap/Advance Loan, Get Funds/Partial, After Funds Gap/Partial Online Paid, Extra Discount Paid/Cheque Amount, Extra Discount Received/Martini Pending, Current Quarter Buy/Current Quarter Buy, Loan Recovered/Loan Recovered, Company Recovery/Company Recovery, Webexcels Buy/Webexcels Buy, Pending Gm/Pending Gm"
   }
  ],
  "templateName": "Daily closing (management)",
  "subject": "Daily Closing",
  "body": "<div style=\"font-family:Arial,sans-serif;font-size:13px;color:#212529\">\n<table border=\"1\" cellpadding=\"5\" cellspacing=\"0\" style=\"border-collapse:collapse;border-color:#dee2e6;font-size:12px;font-family:Arial,sans-serif;width:100%\">\n<thead>\n<tr style=\"background-color:#fcf0db;text-align:center\"><td colspan=\"4\">Start: {{period.start}} End: {{period.end}}</td></tr>\n<tr><th style=\"background-color:#d6f3e9\">Dollar</th><th style=\"background-color:#d6f3e9\">Amount</th><th style=\"background-color:#fde1e1\">Cash</th><th style=\"background-color:#fde1e1\">Amount</th></tr>\n</thead>\n<tbody>{{#each rows}}<tr><td><b>{{label}}</b></td><td>{{value}}</td><td><b>{{cashLabel}}</b></td><td>{{cashValue}}</td></tr>{{/each}}</tbody>\n</table>\n<p style=\"margin:12px 0 0\">Thank you for your prompt attention to this matter.</p>\n</div>",
  "sample": {
   "period": {
    "start": "2026-10-01",
    "end": "2026-12-31"
   },
   "rows": [
    {
     "label": "Total Available Balance",
     "value": "$ 18,420.75",
     "cashLabel": "In Hand Cash",
     "cashValue": "PKR 1,245,600"
    },
    {
     "label": "Current Quarter",
     "value": "$ 12,100.25",
     "cashLabel": "Full Cash",
     "cashValue": "PKR 3,880,000"
    },
    {
     "label": "Last Quarter",
     "value": "$ 6,320.50",
     "cashLabel": "Full Payment",
     "cashValue": "PKR 2,150,000"
    },
    {
     "label": "Required To Pay",
     "value": "$ 15,980.00",
     "cashLabel": "Full Online Paid",
     "cashValue": "PKR 940,000"
    },
    {
     "label": "Gap",
     "value": "$ 2,440.75",
     "cashLabel": "Advance Loan",
     "cashValue": "PKR 310,000"
    },
    {
     "label": "Get Funds",
     "value": "$ 4,420.10",
     "cashLabel": "Partial",
     "cashValue": "PKR 285,000"
    },
    {
     "label": "After Funds Gap",
     "value": "$ -4,420.10",
     "cashLabel": "Partial Online Paid",
     "cashValue": "PKR 195,000"
    },
    {
     "label": "Extra Discount Paid",
     "value": "$ 1,150.00",
     "cashLabel": "Cheque Amount",
     "cashValue": "PKR 450,000"
    },
    {
     "label": "Extra Discount Received",
     "value": "$ 1,840.00",
     "cashLabel": "Martini Pending",
     "cashValue": "PKR 120,500"
    },
    {
     "label": "Current Quarter Buy",
     "value": "$ 9,870.00",
     "cashLabel": "Current Quarter Buy",
     "cashValue": "PKR 2,763,600"
    },
    {
     "label": "Loan Recovered",
     "value": "$ 1,200.00",
     "cashLabel": "Loan Recovered",
     "cashValue": "PKR 336,000"
    },
    {
     "label": "Company Recovery",
     "value": "$ 3,450.00",
     "cashLabel": "Company Recovery",
     "cashValue": "PKR 966,000"
    },
    {
     "label": "Webexcels Buy",
     "value": "$ 2,000.00",
     "cashLabel": "Webexcels Buy",
     "cashValue": "PKR 560,000"
    },
    {
     "label": "Pending Gm",
     "value": "$ 1,780.00",
     "cashLabel": "Pending Gm",
     "cashValue": "PKR 498,400"
    }
   ]
  }
 },
 {
  "key": "martini_pending",
  "label": "Martini pending (dollars not shown)",
  "description": "Bought dollars still marked 'Not Show' (Martini pending) for more than 48 hours; one email to management, sent only when rows exist.",
  "audience": "management",
  "replaces": "gm/martini_dollar_pending_not_show.php (10:00 AM daily)",
  "defaultCron": "0 10 * * *",
  "defaultName": "Martini pending",
  "options": [
   {
    "key": "hours",
    "label": "Pending longer than (hours)",
    "type": "number",
    "default": 48
   }
  ],
  "variables": [
   {
    "name": "report.hours",
    "description": "Delay threshold in hours (old rule: 48)"
   },
   {
    "name": "rows",
    "description": "Not-shown dollar purchases: {{date}} (e.g. 02 Dec 2026), {{buyer}}, {{buyerEmail}} (PayPal reference), {{rate}}, {{dollars}}"
   },
   {
    "name": "totals.dollars",
    "description": "Total dollars of the listed rows"
   }
  ],
  "templateName": "Martini pending (management)",
  "subject": "Martini Pending",
  "body": "<div style=\"font-family:Arial,sans-serif;font-size:13px;color:#212529\">\n<p>Attention To All Team Members,</p>\n<p>Hi there! We are sorry to inform you that our response time has been delayed by more than {{report.hours}} hours.</p>\n<table border=\"1\" cellpadding=\"5\" cellspacing=\"0\" style=\"border-collapse:collapse;border-color:#dee2e6;font-size:12px;font-family:Arial,sans-serif;width:100%\">\n<thead><tr style=\"background-color:#17a2b8;color:#ffffff\"><th>#</th><th>Date</th><th>Buyer</th><th>Email</th><th>Dollar Rate</th><th>Dollar</th></tr></thead>\n<tbody>{{#each rows}}<tr><td>{{@index}}</td><td>{{date}}</td><td>{{buyer}}</td><td>{{buyerEmail}}</td><td>{{rate}}</td><td>$ {{dollars}}</td></tr>{{/each}}</tbody>\n<tr><td><b>Total</b></td><td></td><td></td><td></td><td></td><td><b>$ {{totals.dollars}}</b></td></tr>\n</table>\n<p style=\"margin:12px 0 0\">Thank you for your prompt attention to this matter.</p>\n</div>",
  "sample": {
   "report": {
    "hours": 48
   },
   "rows": [
    {
     "date": "29 Nov 2026",
     "buyer": "Hamza Iqbal",
     "buyerEmail": "buyer.one@example.com",
     "rate": "281.50",
     "dollars": "1,500.00"
    },
    {
     "date": "01 Dec 2026",
     "buyer": "Bilal Ahmed",
     "buyerEmail": "buyer.two@example.com",
     "rate": "282.00",
     "dollars": "750.00"
    }
   ],
   "totals": {
    "dollars": "2,250.00"
   }
  }
 },
 {
  "key": "payment_pending_accounts",
  "label": "GM pending from accounts",
  "description": "GM entries whose accounts approval is still pending more than 48 hours after the request; one email to management (the old script also added a PKR 200 penalty, which is not part of this template).",
  "audience": "management",
  "replaces": "gm/payment_not_receive_acc.php (10:05 and 10:20 AM daily)",
  "defaultCron": "5 10 * * *",
  "defaultName": "Pending GM from accounts",
  "options": [
   {
    "key": "hours",
    "label": "Pending longer than (hours)",
    "type": "number",
    "default": 48
   }
  ],
  "variables": [
   {
    "name": "report.hours",
    "description": "Delay threshold in hours (old rule: 48)"
   },
   {
    "name": "rows",
    "description": "Pending GMs: {{date}} (request date, e.g. 01 Dec 2026), {{company}}, {{package}}, {{person}}, {{dollars}}, {{pkr}}"
   },
   {
    "name": "totals.dollars",
    "description": "Total dollars"
   },
   {
    "name": "totals.pkr",
    "description": "Total PKR"
   }
  ],
  "templateName": "Pending GM from accounts (management)",
  "subject": "Pending Gm From Account",
  "body": "<div style=\"font-family:Arial,sans-serif;font-size:13px;color:#212529\">\n<p>Attention To All Team Members,</p>\n<p>Hi there! We are sorry to inform you that our response time has been delayed by more than {{report.hours}} hours.</p>\n<table border=\"1\" cellpadding=\"5\" cellspacing=\"0\" style=\"border-collapse:collapse;border-color:#dee2e6;font-size:12px;font-family:Arial,sans-serif;width:100%\">\n<thead><tr style=\"background-color:#17a2b8;color:#ffffff\"><th>#</th><th>Date</th><th>Company</th><th>Package</th><th>Person</th><th>Dollar</th><th>Pkr</th></tr></thead>\n<tbody>{{#each rows}}<tr><td>{{@index}}</td><td>{{date}}</td><td>{{company}}</td><td>{{package}}</td><td>{{person}}</td><td>$ {{dollars}}</td><td>{{pkr}}</td></tr>{{/each}}</tbody>\n<tr><td><b>Total</b></td><td></td><td></td><td></td><td></td><td><b>$ {{totals.dollars}}</b></td><td><b>{{totals.pkr}}</b></td></tr>\n</table>\n<p style=\"margin:12px 0 0\">Thank you for your prompt attention to this matter.</p>\n</div>",
  "sample": {
   "report": {
    "hours": 48
   },
   "rows": [
    {
     "date": "30 Nov 2026",
     "company": "Crescent Surgical Co.",
     "package": "Gold",
     "person": "Ali Raza",
     "dollars": "2,999",
     "pkr": "843,000"
    },
    {
     "date": "01 Dec 2026",
     "company": "Al-Noor Textiles",
     "package": "Premium",
     "person": "Sana Khan",
     "dollars": "5,999",
     "pkr": "1,686,000"
    }
   ],
   "totals": {
    "dollars": "8,998",
    "pkr": "2,529,000"
   }
  }
 },
 {
  "key": "payments_recovery",
  "label": "Payments recovery (delayed payments)",
  "description": "Delayed GM payments still pending with accounts, with paid and due amounts; overdue rows highlighted red; one email to management.",
  "audience": "management",
  "replaces": "cashDollarsRecovery.php (8:05 AM daily)",
  "defaultCron": "5 8 * * *",
  "defaultName": "Payments recovery",
  "options": [],
  "variables": [
   {
    "name": "rows",
    "description": "Delayed payments: {{installmentDate}}, {{company}}, {{isOverdue}} (true when installment date is today or past; company shown red), {{person}}, {{totalDollars}}, {{totalPkr}}, {{chequeNo}}, {{paid}}, {{due}}, {{createDate}}"
   },
   {
    "name": "totals.dollars",
    "description": "Sum of grand total dollars"
   },
   {
    "name": "totals.pkr",
    "description": "Sum of grand total PKR"
   },
   {
    "name": "totals.paid",
    "description": "Sum paid (USD)"
   },
   {
    "name": "totals.due",
    "description": "Sum due (USD)"
   }
  ],
  "templateName": "Payments recovery (management)",
  "subject": "Payments Recovery",
  "body": "<div style=\"font-family:Arial,sans-serif;font-size:13px;color:#212529\">\n<p>Attention To All Team Members,</p>\n<p>Please be advised that payments for company accounts are expected to be settled by the due date. We have noticed some delays in payments recently.</p>\n<p>To avoid any interruptions to your services, kindly ensure that your payments are made promptly.</p>\n<table border=\"1\" cellpadding=\"5\" cellspacing=\"0\" style=\"border-collapse:collapse;border-color:#dee2e6;font-size:12px;font-family:Arial,sans-serif;width:100%\">\n<thead><tr style=\"background-color:#d1e7dd\"><th>No</th><th>Installment Date</th><th>Company</th><th>Person</th><th>Grand Total Dollar</th><th>Grand Total Pkr</th><th>Cheque No</th><th>Pay</th><th>Due</th><th>Create Date</th></tr></thead>\n<tbody>{{#each rows}}<tr><th>{{@index}}</th><th>{{installmentDate}}</th><td{{#if isOverdue}} style=\"color:#dc3545\"{{/if}}>{{company}}</td><td>{{person}}</td><td>$ {{totalDollars}}</td><td>{{totalPkr}}</td><td>{{chequeNo}}</td><td>$ {{paid}}</td><td>$ {{due}}</td><td>{{createDate}}</td></tr>{{/each}}\n<tr><th>Total</th><th></th><th></th><th></th><th>$ {{totals.dollars}}</th><th>{{totals.pkr}}</th><th></th><th>$ {{totals.paid}}</th><th>$ {{totals.due}}</th><th></th></tr>\n</tbody>\n</table>\n<p>Thank you for your understanding.</p>\n</div>",
  "sample": {
   "rows": [
    {
     "installmentDate": "2026-11-28",
     "company": "Sialkot Leather Works",
     "isOverdue": true,
     "person": "Sana Khan",
     "totalDollars": "1,500",
     "totalPkr": "421,500",
     "chequeNo": "004512",
     "paid": "500",
     "due": "1,000",
     "createDate": "15-11-2026"
    },
    {
     "installmentDate": "2026-12-10",
     "company": "Prime Sports Gear",
     "isOverdue": false,
     "person": "Usman Tariq",
     "totalDollars": "2,000",
     "totalPkr": "562,000",
     "chequeNo": "",
     "paid": "0",
     "due": "2,000",
     "createDate": "20-11-2026"
    }
   ],
   "totals": {
    "dollars": "3,500",
    "pkr": "983,500",
    "paid": "500",
    "due": "3,000"
   }
  }
 },
 {
  "key": "late_attendance_employee",
  "label": "Late attendance (employee notice)",
  "description": "Notice to each employee who checked in after their late threshold today (DRM attendance or thumbprint machine); one email per late employee.",
  "audience": "employee",
  "replaces": "attendance_notification.php individual notices (11:00 AM Mon-Sat)",
  "defaultCron": "0 11 * * 1-6",
  "defaultName": "Late attendance - employee notice",
  "options": [],
  "variables": [
   {
    "name": "employee.name",
    "description": "Employee name"
   },
   {
    "name": "attendance.checkIn",
    "description": "Check-in time, e.g. 09:34 AM"
   },
   {
    "name": "attendance.minutesLate",
    "description": "Minutes late against the employee's threshold"
   },
   {
    "name": "attendance.expectedTime",
    "description": "Expected arrival time, e.g. 9:11 AM"
   },
   {
    "name": "attendance.source",
    "description": "Where the check-in was recorded: DRM System or Thumbprint Machine"
   }
  ],
  "templateName": "Late attendance notice (employee)",
  "subject": "Late Attendance Notification",
  "body": "<div style=\"max-width:600px;margin:0 auto;padding:20px;border:1px solid #dddddd;border-radius:5px;font-family:Arial,sans-serif;line-height:1.6;color:#333333\">\n<div style=\"background-color:#f8f8f8;padding:10px;border-bottom:1px solid #dddddd;text-align:center\"><h2 style=\"margin:0\">Late Attendance Notification</h2></div>\n<div style=\"padding:20px 0\">\n<p>Dear <strong>{{employee.name}}</strong>,</p>\n<p>Our records indicate that you arrived at <span style=\"font-weight:bold;color:#d9534f\">{{attendance.checkIn}}</span> today, which is <span style=\"font-weight:bold;color:#d9534f\">{{attendance.minutesLate}} minutes</span> later than the expected arrival time of {{attendance.expectedTime}}.</p>\n<p>This late attendance was recorded in the <span style=\"font-weight:bold;color:#4a76a8\">{{attendance.source}}</span>.</p>\n<p>Regular and punctual attendance is essential for maintaining workplace productivity and demonstrating professionalism. Please make necessary arrangements to arrive on time in the future.</p>\n<p>If you believe this is an error or have any questions, please contact your branch manager.</p>\n<p>Thank you for your understanding and cooperation.</p>\n<p>Best regards,<br>HR Department<br>WebExcels</p>\n</div>\n<div style=\"font-size:12px;color:#777777;text-align:center;border-top:1px solid #dddddd;padding-top:10px\"><p>This is an automated notification. Please do not reply to this email.</p></div>\n</div>",
  "sample": {
   "employee": {
    "name": "Ali Raza"
   },
   "attendance": {
    "checkIn": "09:34 AM",
    "minutesLate": 23,
    "expectedTime": "9:11 AM",
    "source": "Thumbprint Machine"
   }
  }
 },
 {
  "key": "late_attendance_summary",
  "label": "Late attendance report (management / branch)",
  "description": "Daily list of late employees grouped by branch for management; with a branch selected it becomes that branch manager's report (adds the System column).",
  "audience": "management",
  "replaces": "attendance_notification.php summary + branch reports (11:00 AM Mon-Sat)",
  "defaultCron": "0 11 * * 1-6",
  "defaultName": "Daily late attendance report",
  "options": [
   {
    "key": "branch",
    "label": "Branch",
    "type": "select",
    "choices": [
     "All",
     "Lahore",
     "Sialkot"
    ],
    "default": "All"
   }
  ],
  "variables": [
   {
    "name": "report.date",
    "description": "Report date (YYYY-MM-DD)"
   },
   {
    "name": "report.branch",
    "description": "Branch name for a branch report; empty = all branches"
   },
   {
    "name": "report.generatedAt",
    "description": "Generation timestamp"
   },
   {
    "name": "totals.late",
    "description": "Total late employees in the report"
   },
   {
    "name": "branches",
    "description": "Groups by branch (sorted by name): {{name}}, {{count}}, and {{#each employees}} sorted by minutes late desc: {{name}}, {{email}}, {{checkIn}}, {{minutesLate}}, {{isSevere}} (>30 min), {{isModerate}} (16-30 min), {{hasSpecialThreshold}}, {{expectedTime}}, {{source}}"
   }
  ],
  "templateName": "Daily late attendance report (management)",
  "subject": "{{#if report.branch}}{{report.branch}} Branch - Late Attendance Report{{else}}Daily Late Attendance Report{{/if}} - {{report.date}}",
  "body": "<div style=\"max-width:600px;margin:0 auto;padding:20px;border:1px solid #dddddd;border-radius:5px;font-family:Arial,sans-serif;line-height:1.6;color:#333333;max-width:800px\">\n<div style=\"background-color:#4a76a8;color:#ffffff;padding:10px;text-align:center\"><h2 style=\"margin:0\">{{#if report.branch}}Late Attendance Report{{else}}Daily Late Attendance Report{{/if}}</h2><p style=\"margin:4px 0 0\">{{report.date}}</p></div>\n{{#if report.branch}}<div style=\"background-color:#e8f0fe;padding:8px;text-align:center\"><h3 style=\"margin:0\">{{report.branch}} Branch</h3></div>{{/if}}\n<div style=\"padding:20px 0\">\n<p>Dear {{#if report.branch}}{{report.branch}} Branch Manager{{else}}Management{{/if}},</p>\n<p>{{#if report.branch}}This is your branch-specific late attendance report for today. A total of <strong>{{totals.late}}</strong> employees from your branch were late.{{else}}This is an automated report of employees who arrived late today. A total of <strong>{{totals.late}}</strong> employees were late.{{/if}}</p>\n<table border=\"1\" cellpadding=\"8\" cellspacing=\"0\" style=\"border-collapse:collapse;border-color:#dddddd;width:100%;font-size:13px\">\n<thead><tr style=\"background-color:#f2f2f2\"><th>#</th><th>{{#if report.branch}}Employee Name{{else}}Name{{/if}}</th><th>Email</th><th>Check-in Time</th><th>Minutes Late</th>{{#if report.branch}}<th>System</th>{{/if}}</tr></thead>\n<tbody>{{#each branches}}<tr><td colspan=\"{{#if @root.report.branch}}6{{else}}5{{/if}}\" style=\"background-color:#f0f0f0;font-weight:bold;padding:8px\">Branch: {{name}} - {{count}} late employee(s)</td></tr>\n{{#each employees}}<tr><td>{{@index}}</td><td>{{name}}{{#if hasSpecialThreshold}} <span style=\"color:#4a76a8;font-size:11px\">(Expected: {{expectedTime}})</span>{{/if}}</td><td>{{email}}</td><td>{{checkIn}}</td><td style=\"font-weight:bold;color:{{#if isSevere}}#d9534f{{else}}{{#if isModerate}}#f0ad4e{{else}}#5bc0de{{/if}}{{/if}}\">{{minutesLate}} minutes</td>{{#if @root.report.branch}}<td>{{source}}</td>{{/if}}</tr>{{/each}}{{/each}}</tbody>\n</table>\n<div style=\"background-color:#f9f9f9;padding:10px;margin-top:16px;border-left:4px solid #4a76a8\">\n<h3 style=\"margin:0 0 6px\">{{#if report.branch}}Branch Summary{{else}}Summary{{/if}}</h3>\n{{#if report.branch}}<p style=\"margin:0\">Branch: <strong>{{report.branch}}</strong></p>{{/if}}\n<p style=\"margin:0\">Total Late Employees: <strong>{{totals.late}}</strong></p>\n<p style=\"margin:0\">Report Generated: <strong>{{report.generatedAt}}</strong></p>\n</div>\n<p>{{#if report.branch}}Please follow up with the above employees regarding their late attendance. Individual notification emails have also been sent to each employee.{{else}}Individual notification emails have been sent to each late employee.{{/if}}</p>\n<p>Best regards,<br>HR Department<br>WebExcels</p>\n</div>\n<div style=\"font-size:12px;color:#777777;text-align:center;border-top:1px solid #dddddd;padding-top:10px\"><p>This is an automated report. Please do not reply to this email.</p></div>\n</div>",
  "sample": {
   "report": {
    "date": "2026-12-04",
    "branch": "",
    "generatedAt": "2026-12-04 11:00:03"
   },
   "totals": {
    "late": 4
   },
   "branches": [
    {
     "name": "Lahore",
     "count": 2,
     "employees": [
      {
       "name": "Usman Tariq",
       "email": "usman.tariq@example.com",
       "checkIn": "10:52 AM",
       "minutesLate": 41,
       "isSevere": true,
       "isModerate": false,
       "hasSpecialThreshold": true,
       "expectedTime": "10:11 AM",
       "source": "DRM System"
      },
      {
       "name": "Hina Shah",
       "email": "hina.shah@example.com",
       "checkIn": "09:20 AM",
       "minutesLate": 9,
       "isSevere": false,
       "isModerate": false,
       "hasSpecialThreshold": false,
       "expectedTime": "9:11 AM",
       "source": "Thumbprint Machine"
      }
     ]
    },
    {
     "name": "Sialkot",
     "count": 2,
     "employees": [
      {
       "name": "Ali Raza",
       "email": "ali.raza@example.com",
       "checkIn": "09:34 AM",
       "minutesLate": 23,
       "isSevere": false,
       "isModerate": true,
       "hasSpecialThreshold": false,
       "expectedTime": "9:11 AM",
       "source": "Thumbprint Machine"
      },
      {
       "name": "Sana Khan",
       "email": "sana.khan@example.com",
       "checkIn": "09:15 AM",
       "minutesLate": 4,
       "isSevere": false,
       "isModerate": false,
       "hasSpecialThreshold": false,
       "expectedTime": "9:11 AM",
       "source": "DRM System"
      }
     ]
    }
   ]
  }
 },
 {
  "key": "domain_renewal_reminder",
  "label": "Domain / hosting / SSL renewal reminder",
  "description": "Customer reminder that domain, hosting or SSL services expire in 90/60/45/25/7/1 days, one email per company with the renewal proposal invoice attached by the job.",
  "audience": "customer",
  "replaces": "domain_renewal_reminder.php via cron_scripts/domain_renewal_reminder_cron.php (9:30 AM daily)",
  "defaultCron": "30 9 * * *",
  "defaultName": "Domain renewal reminders",
  "options": [
   {
    "key": "intervals",
    "label": "Days before expiry",
    "type": "text",
    "default": "90,60,45,25,7,1"
   }
  ],
  "variables": [
   {
    "name": "customer.name",
    "description": "Customer contact name (falls back to company name)"
   },
   {
    "name": "report.serviceWord",
    "description": "\"one\" for a single service, \"all\" for several (old wording)"
   },
   {
    "name": "items",
    "description": "Expiring services: {{domain}}, {{typeLabel}} (Hosting/Ssl, empty for a domain), {{expiry}} (dd/mm/yyyy)"
   },
   {
    "name": "company.phone",
    "description": "Support phone (UAN) shown in the signature; leave empty to hide"
   }
  ],
  "templateName": "Renewal reminder (customer)",
  "subject": "Renewal Reminder: Domain, Hosting & SSL Certificate",
  "body": "<div style=\"font-family:Arial,sans-serif;font-size:13px;color:#212529;line-height:1.5\">\n<p>Dear {{customer.name}},</p>\n<p>This is a friendly reminder that {{report.serviceWord}} of your domain, web hosting, and SSL certificate are due for renewal soon for:</p>\n<p>{{#each items}}{{domain}}{{#if typeLabel}} ({{typeLabel}}){{/if}} — Expiry: {{expiry}}<br>{{/each}}</p>\n<p>Kindly find the attached renewal proposal and arrange the payment on time to avoid any service interruption or website downtime.</p>\n<p>For renewal assistance, please feel free to contact us.</p>\n<p>Best regards,<br>Support Team{{#if company.phone}}<br>UAN {{company.phone}}{{/if}}</p>\n</div>",
  "sample": {
   "customer": {
    "name": "Imran Siddiqui"
   },
   "report": {
    "serviceWord": "all"
   },
   "items": [
    {
     "domain": "crescentsurgical.example",
     "typeLabel": "",
     "expiry": "03/01/2027"
    },
    {
     "domain": "crescentsurgical.example",
     "typeLabel": "Hosting",
     "expiry": "03/01/2027"
    },
    {
     "domain": "crescentsurgical.example",
     "typeLabel": "Ssl",
     "expiry": "10/01/2027"
    }
   ],
   "company": {
    "phone": "+92-300-0000000"
   }
  }
 },
 {
  "key": "alibaba_temp_payment",
  "label": "Alibaba payment confirmation",
  "description": "Manual (button-triggered) list of temporary Alibaba payments still processing, with buyer PayPal accounts, amounts and screenshots; sent to the user who triggers it.",
  "audience": "user",
  "replaces": "AlibabaTemPayment.php (manual 'Generate Email' button on Dollar System > Temp Payment; not in crontab)",
  "defaultCron": "0 9 * * 1-6",
  "defaultName": "Alibaba payment confirmation",
  "options": [],
  "variables": [
   {
    "name": "rows",
    "description": "Processing temp payments: {{date}}, {{channelPartner}}, {{memberId}}, {{company}}, {{product}}, {{orderType}} (Nc/Rc/Ec), {{contractNo}}, {{contractAmount}}, and {{#each buyers}}: {{paypalEmail}}, {{dollars}}, {{screenshotUrl}} (empty = no image)"
   }
  ],
  "templateName": "Alibaba payment confirmation (user)",
  "subject": "Alibaba Payment Confirmation",
  "body": "<div style=\"font-family:Arial,sans-serif;font-size:13px;color:#212529\">\n<table border=\"1\" cellpadding=\"5\" cellspacing=\"0\" style=\"border-collapse:collapse;border-color:#dee2e6;font-size:12px;font-family:Arial,sans-serif;width:100%\">\n<thead><tr style=\"height:50px;background-color:#f99d39;font-size:16px\"><th>No</th><th>Date</th><th>Channel Partner</th><th>Member Id</th><th>Company Name</th><th>Product Purchased</th><th>Order Type</th><th>Contract No</th><th>Contract Amount</th><th>PayPal Account</th><th>PayPal Amount</th><th>Attach</th></tr></thead>\n<tbody>{{#each rows}}<tr><td>{{@index}}</td><td>{{date}}</td><td>{{channelPartner}}</td><td>{{memberId}}</td><td>{{company}}</td><td>{{product}}</td><td>{{orderType}}</td><td>{{contractNo}}</td><td>{{contractAmount}}</td><td>{{#each buyers}}<span>{{paypalEmail}}<br></span>{{/each}}</td><td>{{#each buyers}}<span>{{dollars}}<br></span>{{/each}}</td><td>{{#each buyers}}{{#if screenshotUrl}}<a href=\"{{screenshotUrl}}\"><img src=\"{{screenshotUrl}}\" width=\"50\" height=\"50\" style=\"border-radius:50%\" alt=\"screenshot\"></a><br>{{/if}}{{/each}}</td></tr>{{/each}}</tbody>\n</table>\n</div>",
  "sample": {
   "rows": [
    {
     "date": "03-12-2026",
     "channelPartner": "Web Excels",
     "memberId": "pk1029384756",
     "company": "Crescent Surgical Co.",
     "product": "Gold",
     "orderType": "Nc",
     "contractNo": "CT-778812",
     "contractAmount": "2,999",
     "buyers": [
      {
       "paypalEmail": "buyer.one@example.com",
       "dollars": "1,500",
       "screenshotUrl": "https://example.com/screens/a1.jpg"
      },
      {
       "paypalEmail": "buyer.two@example.com",
       "dollars": "1,499",
       "screenshotUrl": ""
      }
     ]
    },
    {
     "date": "04-12-2026",
     "channelPartner": "Web Excels",
     "memberId": "pk5566778899",
     "company": "Al-Noor Textiles",
     "product": "Premium",
     "orderType": "Rc",
     "contractNo": "CT-778901",
     "contractAmount": "5,999",
     "buyers": [
      {
       "paypalEmail": "buyer.three@example.com",
       "dollars": "5,999",
       "screenshotUrl": "https://example.com/screens/b2.jpg"
      }
     ]
    }
   ]
  }
 }
] as const;
