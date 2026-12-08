<?php
include(__DIR__ . "/../func.php");
use PHPMailer\PHPMailer\PHPMailer;
use PHPMailer\PHPMailer\Exception;

require __DIR__ . '/../../assets/PHPMailer/PHPMailer/src/Exception.php';
require __DIR__ . '/../../assets/PHPMailer/PHPMailer/src/PHPMailer.php';
require __DIR__ . '/../../assets/PHPMailer/PHPMailer/src/SMTP.php';

function sendDDManagerDelayEmail($con)
{
    $excludedProjects = [
        'Domain Registration','1 Year','country Base Domain','On Request (Custom Price)',
        'Pk Domain (2 Years)','Hosting Plan','Aluminum Hosting Plan','Copper Hosting Plan',
        'Silver Hosting Plan','Gold Hosting Plan','Diamond Hosting Plan','Platinum Hosting Plan',
        'SSL Certificate','Cloud Vps Professional','Cloud Vps Business'
    ];
    $excludedProjectsList = "'" . implode("','", $excludedProjects) . "'";

    // ✅ Query restricted to roleId = 39 (D&D Manager only)
    $query = "
        SELECT cp.pro_id, cp.project, cp.create_data, cp.com_id,
               SUM(CASE WHEN ta.fy_status = 1 THEN 1 ELSE 0 END) AS completed_tasks,
               COUNT(ta.id) AS total_tasks
        FROM webxl_create_project cp
        LEFT JOIN webxl_task_assign ta ON cp.pro_id = ta.pro_id
        LEFT JOIN webxl_user u ON cp.user_id = u.user_id
        WHERE cp.pro_id != ''
          AND cp.project NOT IN ($excludedProjectsList)
          AND FIND_IN_SET(39, u.roleId)   -- ✅ only D&D Manager
          AND DATE(cp.create_data) > DATE_SUB(NOW(), INTERVAL 3 MONTH)
        GROUP BY cp.pro_id
        ORDER BY cp.pro_id DESC
    ";

    $result = mysqli_query($con, $query);
    if (!$result) {
        return "Query Error: " . mysqli_error($con);
    }

    $projects = mysqli_fetch_all($result, MYSQLI_ASSOC);

    $delayedCount = 0;
    $onTimeCount = 0;
    $noTaskCount = 0;

    $currentDate = date('d-M-Y');

    $emailBody = "
    <html>
    <head>
        <style>
            body { font-family: Arial, sans-serif; font-size: 14px; background: #f4f4f4; }
            .container { background: #fff; padding: 20px; border-radius: 6px; }
            h2 { color: #28a745; margin-bottom: 10px; }
            table { width: 100%; border-collapse: collapse; margin-top: 20px; font-size: 12px; }
            th { background: #28a745; color: #fff; padding: 8px; text-align: left; }
            td { padding: 8px; border-bottom: 1px solid #ddd; }
            tr:nth-child(even) { background: #f9f9f9; }
            .summary { margin: 15px 0; padding: 10px; background: #e9f7ef; border: 1px solid #28a745; border-radius: 4px; }
            .stat { display: inline-block; margin-right: 20px; font-weight: bold; }
            .delayed { color: red; }
            .ontime { color: green; }
            .notask { color: orange; }
        </style>
    </head>
    <body>
    <div class='container'>
        <h2>Project Report - D&D Manager</h2>
        <p>Report  Date: {$currentDate}</p>
    ";

    if (empty($projects)) {
        $emailBody .= "<p><b>No projects found for D&D Manager in last 3 months.</b></p></div></body></html>";
        return sendEmail($emailBody, 0, 0, 0, 0);
    }

    $rows = "";
    $i = 1;
   foreach ($projects as $proj) {
    if ($proj['total_tasks'] == 0) {
        $status = "<span class='notask'>No Tasks</span>";
        $noTaskCount++;
    } elseif ($proj['completed_tasks'] == $proj['total_tasks']) {
        $status = "<span class='ontime'>Completed</span>";
        $onTimeCount++;
    } else {
        // Calculate completion percentage
        $completionPercentage = round(($proj['completed_tasks'] / $proj['total_tasks']) * 100);
        
        // Determine status based on completion percentage and your criteria
        if ($completionPercentage >= 90) {
            $status = "<span class='ontime'>Department Approval: 1d</span>";
            $onTimeCount++;
        } elseif ($completionPercentage >= 75) {
            $status = "<span style='color: orange; font-weight: bold;'>Department Not Ended: 3d</span>";
            $delayedCount++;
        } else {
            $status = "<span class='delayed'>Project Deadline: 1d</span>";
            $delayedCount++;
        }
    }

    $rows .= "
    <tr>
        <td>" . date('d-m-Y', strtotime($proj['create_data'])) . "</td>
        <td>" . comname($proj['com_id']) . "</td>
        <td>{$i}</td>
        <td>{$proj['project']}</td>
        <td>D&D Department</td>
        <td>{$status}</td>
    </tr>";
    $i++;
}

$totalProjects = $delayedCount + $onTimeCount + $noTaskCount;

$emailBody .= "
    <div class='summary'>
        <span class='stat delayed'>Critical: {$delayedCount}</span>
        <span class='stat ontime'>Approval Needed: {$onTimeCount}</span>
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
                <th>Status</th>
            </tr>
        </thead>
        <tbody>{$rows}</tbody>
    </table>
    </div>
    </body>
    </html>";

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
       


        $mail->isHTML(true);
        $mail->Subject = "D&D Manager Project Report - " . date('d-M-Y');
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
if (mysqli_connect_errno()) {
    exit("DB connect error: " . mysqli_connect_error());
}

echo sendDDManagerDelayEmail($con);

mysqli_close($con);
?>
