<?php
include(__DIR__ . "/../func.php");

use PHPMailer\PHPMailer\PHPMailer;
use PHPMailer\PHPMailer\Exception;

require __DIR__ . '/../../assets/PHPMailer/PHPMailer/src/Exception.php';
require __DIR__ . '/../../assets/PHPMailer/PHPMailer/src/PHPMailer.php';
require __DIR__ . '/../../assets/PHPMailer/PHPMailer/src/SMTP.php';

function sendDailyProductPostingReport($con)
{
    $excludedProjects = [
        'Domain Registration','1 Year','country Base Domain','On Request (Custom Price)',
        'Pk Domain (2 Years)','Hosting Plan','Aluminum Hosting Plan','Copper Hosting Plan',
        'Silver Hosting Plan','Gold Hosting Plan','Diamond Hosting Plan','Platinum Hosting Plan',
        'SSL Certificate','Cloud Vps Professional','Cloud Vps Business'
    ];
    $excludedProjectsList = "'" . implode("','", $excludedProjects) . "'";

    // Fetch Product Posting tasks assigned today
    $query = "
        SELECT 
            cp.pro_id, 
            cp.project, 
            cp.create_data, 
            cp.com_id,
            wu.name AS assigned_user,
            SUM(CASE WHEN ta.fy_status = 1 THEN 1 ELSE 0 END) AS completed_tasks,
            COUNT(ta.id) AS total_tasks
        FROM webxl_create_project cp
        LEFT JOIN webxl_task_assign ta ON cp.pro_id = ta.pro_id
        LEFT JOIN webxl_tasks_list tl ON ta.task_id = tl.id
        LEFT JOIN webxl_user wu ON ta.user_id = wu.user_id
        WHERE cp.project NOT IN ($excludedProjectsList)
          AND LOWER(TRIM(tl.department_id)) LIKE 'product posting%'
          AND DATE(ta.assign_date) = CURDATE()
        GROUP BY cp.pro_id
        ORDER BY cp.pro_id DESC
    ";

    $result = mysqli_query($con, $query);
    if (!$result) return "❌ Query Error: " . mysqli_error($con);

    $projects = mysqli_fetch_all($result, MYSQLI_ASSOC);
    $delayedCount = 0; $onTimeCount = 0; $noTaskCount = 0; $currentDate = date('d-M-Y');

    $emailBody = "
    <html>
    <head>
        <style>
            body { font-family: Arial, sans-serif; font-size: 14px; background: #f4f4f4; }
            .container { background: #fff; padding: 20px; border-radius: 6px; }
            h2 { color: #3bac79; margin-bottom: 10px; }
            table { width: 100%; border-collapse: collapse; margin-top: 20px; font-size: 12px; }
            th { background: #3bac79; color: #fff; padding: 8px; text-align: left; }
            td { padding: 8px; border-bottom: 1px solid #ddd; }
            tr:nth-child(even) { background: #f9f9f9; }
            .summary { margin: 15px 0; padding: 10px; background: #e8f5e9; border: 1px solid #3bac79; border-radius: 4px; }
            .stat { display: inline-block; margin-right: 20px; font-weight: bold; }
            .delayed { color: red; } .ontime { color: green; } .notask { color: orange; }
        </style>
    </head>
    <body>
    <div class='container'>
        <h2>Daily Product Posting Report</h2>
        <p>Date: {$currentDate}</p>";

    if (empty($projects)) {
        $emailBody .= "<p><b>No Product Posting tasks for today.</b></p></div></body></html>";
        return sendEmail($emailBody, 0, 0, 0, 0);
    }

    $rows = ""; $i = 1;
    foreach ($projects as $proj) {
        if ($proj['total_tasks'] == 0) {
            $status = "<span class='notask'>🟠 No Tasks</span>";
            $noTaskCount++;
        } else {
            $completionPercentage = round(($proj['completed_tasks'] / $proj['total_tasks']) * 100);
            if ($completionPercentage == 100) {
                $status = "<span class='ontime'>✅ Completed</span>";
                $onTimeCount++;
            } elseif ($completionPercentage >= 90) {
                $status = "<span class='ontime'>✅ Department Approval</span>";
                $onTimeCount++;
            } elseif ($completionPercentage >= 75) {
                $status = "<span style='color: orange; font-weight: bold;'>⚠️ In Progress ({$completionPercentage}%)</span>";
                $delayedCount++;
            } else {
                $status = "<span class='delayed'>⏱️ Behind Schedule ({$completionPercentage}%)</span>";
                $delayedCount++;
            }
        }

        $assigned = !empty($proj['assigned_user']) ? $proj['assigned_user'] : 'N/A';
        $rows .= "
        <tr>
            <td>" . date('d-m-Y', strtotime($proj['create_data'])) . "</td>
            <td>" . comname($proj['com_id']) . "</td>
            <td>{$i}</td>
            <td>{$proj['project']}</td>
            <td>Product Posting</td>
            <td>{$assigned}</td>

        </tr>";
        $i++;
    }

    $totalProjects = $delayedCount + $onTimeCount + $noTaskCount;

    $emailBody .= "
    <div class='summary'>
        <span class='stat delayed'>Delayed: {$delayedCount}</span>
        <span class='stat ontime'>On Time: {$onTimeCount}</span>
        <span class='stat notask'>No Tasks: {$noTaskCount}</span>
        <span class='stat'>Total: {$totalProjects}</span>
    </div>
    <table>
        <thead>
            <tr>
                <th>Project Created Date</th>
                <th>Company</th>
                <th>#</th>
                <th>Project Name</th>
                <th>Department</th>
                <th>Assigned User</th>
              
            </tr>
        </thead>
        <tbody>{$rows}</tbody>
    </table>
    </div></body></html>";

    return sendEmail($emailBody, $delayedCount, $onTimeCount, $noTaskCount, $totalProjects);
}

function sendEmail($emailBody, $delayedCount, $onTimeCount, $noTaskCount, $totalProjects)
{
    $mail = new PHPMailer(true);
    try {
        $mail->isSMTP();
        $mail->Host = 'mail.webexcels.pk';
        $mail->SMTPAuth = false;
        $mail->SMTPAutoTLS = false;
        $mail->SMTPSecure = false;
        $mail->Port = 25;

        $mail->setFrom('support@webexcels.com', 'Web Excels Project Management');
         $mail->addAddress('info@webexcels.com', 'Product Posting Manager');
        $mail->addAddress('kashif@webexcels.com', 'Product Posting Manager');
        $mail->addAddress('jibran@webexcels.com', 'Product Posting Manager');
        $mail->addAddress('web@webexcels.com', 'Product Posting Manager');

        $mail->isHTML(true);
        $mail->Subject = "Daily Product Posting Report - " . date('d-M-Y');
        $mail->Body = $emailBody;
        $mail->AltBody = "Summary: {$delayedCount} Delayed, {$onTimeCount} On Time, {$noTaskCount} No Tasks (Total: {$totalProjects})";

        $mail->send();
        return "✅ Email sent! Summary: {$delayedCount} Delayed, {$onTimeCount} On Time, {$noTaskCount} No Tasks. Total: {$totalProjects}";
    } catch (Exception $e) {
        return "Mailer Error: {$mail->ErrorInfo}";
    }
}

// DB connection
$con = mysqli_connect("localhost", "drm", "XUPUCCbOef33P18", "ndrm");
if (mysqli_connect_errno()) exit("DB connect error: " . mysqli_connect_error());

echo sendDailyProductPostingReport($con);
mysqli_close($con);
?>
