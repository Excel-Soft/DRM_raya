<?php
include(__DIR__ . "/../func.php");

use PHPMailer\PHPMailer\PHPMailer;
use PHPMailer\PHPMailer\Exception;

require __DIR__ . '/../../assets/PHPMailer/PHPMailer/src/Exception.php';
require __DIR__ . '/../../assets/PHPMailer/PHPMailer/src/PHPMailer.php';
require __DIR__ . '/../../assets/PHPMailer/PHPMailer/src/SMTP.php';

// ====== Mailer Config ======
function getMailer()
{
    $mail = new PHPMailer(true);
    $mail->isSMTP();
    $mail->Host = 'mail.webexcels.pk';
    $mail->SMTPAuth = false;
    $mail->SMTPAutoTLS = false;
    $mail->SMTPSecure = false;
    $mail->Port = 25;
    $mail->setFrom('support@webexcels.pk', 'Web Excels');
    $mail->isHTML(true);
    return $mail;
}

// ====== Debug function ======
function debugAvailableDepartments()
{
    global $con;
    $query = "
        SELECT DISTINCT department_id, COUNT(*) as task_count 
        FROM webxl_tasks_list 
        WHERE department_id IS NOT NULL 
        AND department_id != ''
        GROUP BY department_id
    ";
    $result = mysqli_query($con, $query);
    if ($result) {
        $departments = mysqli_fetch_all($result, MYSQLI_ASSOC);
        echo "DEBUG: Available departments in webxl_tasks_list:\n";
        foreach ($departments as $dept) {
            echo " - '" . $dept['department_id'] . "' (" . $dept['task_count'] . " tasks)\n";
        }
        return $departments;
    }
    return [];
}

// ====== Get Today's Tasks ======
function getTodayTasksForAll($department = 'D&D Department')
{
    global $con;
    echo "DEBUG: Searching for department: '" . $department . "'\n";
    $query = "
        SELECT 
            webxl_quotation_services.name,
            webxl_create_project.project,
            webxl_create_project.com_id,
            webxl_create_project.pro_id,
            webxl_task_assign.id,
            webxl_task_assign.pro_id,
            webxl_task_assign.assign_date,
            webxl_task_assign.user_id,
            webxl_task_assign.task_id,
            webxl_task_assign.hours,
            webxl_task_assign.min,
            webxl_task_assign.links,
            webxl_task_assign.timespent,
            webxl_task_assign.totalTimespent,
            webxl_task_assign.stauts,
            webxl_tasks_list.name AS task_name,
            webxl_tasks_list.hours AS task_hours,
            webxl_tasks_list.mins AS task_mins,
            webxl_tasks_list.department_id
        FROM webxl_quotation_services
        LEFT JOIN webxl_create_project ON webxl_quotation_services.name = webxl_create_project.project
        LEFT JOIN webxl_task_assign ON webxl_create_project.pro_id = webxl_task_assign.pro_id
        LEFT JOIN webxl_tasks_list ON webxl_task_assign.task_id = webxl_tasks_list.id
        WHERE DATE(webxl_task_assign.assign_date) = CURDATE()
        AND LOWER(TRIM(webxl_tasks_list.department_id)) = LOWER(TRIM(?))
    ";

    $stmt = mysqli_prepare($con, $query);
    if (!$stmt) {
        echo "DEBUG: Prepare failed: " . mysqli_error($con) . "\n";
        return [];
    }
    $department_clean = strtolower(trim($department));
    mysqli_stmt_bind_param($stmt, 's', $department_clean);
    if (!mysqli_stmt_execute($stmt)) {
        echo "DEBUG: Execute failed: " . mysqli_stmt_error($stmt) . "\n";
        return [];
    }
    $result = mysqli_stmt_get_result($stmt);
    if (!$result) {
        echo "DEBUG: Get result failed: " . mysqli_error($con) . "\n";
        return [];
    }

    $tasks = mysqli_fetch_all($result, MYSQLI_ASSOC);
    echo "DEBUG: Found " . count($tasks) . " tasks for department '" . $department . "'\n";
    return $tasks;
}

function getTodayTasksAllDepartments()
{
    global $con;
    echo "DEBUG: Searching for tasks from ALL departments today\n";
    $query = "
        SELECT 
            webxl_quotation_services.name,
            webxl_create_project.project,
            webxl_create_project.com_id,
            webxl_create_project.pro_id,
            webxl_task_assign.id,
            webxl_task_assign.pro_id,
            webxl_task_assign.assign_date,
            webxl_task_assign.user_id,
            webxl_task_assign.task_id,
            webxl_task_assign.hours,
            webxl_task_assign.min,
            webxl_task_assign.links,
            webxl_task_assign.timespent,
            webxl_task_assign.totalTimespent,
            webxl_task_assign.stauts,
            webxl_tasks_list.name AS task_name,
            webxl_tasks_list.hours AS task_hours,
            webxl_tasks_list.mins AS task_mins,
            webxl_tasks_list.department_id
        FROM webxl_quotation_services
        LEFT JOIN webxl_create_project ON webxl_quotation_services.name = webxl_create_project.project
        LEFT JOIN webxl_task_assign ON webxl_create_project.pro_id = webxl_task_assign.pro_id
        LEFT JOIN webxl_tasks_list ON webxl_task_assign.task_id = webxl_tasks_list.id
        WHERE DATE(webxl_task_assign.assign_date) = CURDATE()
    ";
    $result = mysqli_query($con, $query);
    if (!$result) {
        echo "DEBUG: SQL Error: " . mysqli_error($con) . "\n";
        return [];
    }
    $tasks = mysqli_fetch_all($result, MYSQLI_ASSOC);
    echo "DEBUG: Found " . count($tasks) . " total tasks today\n";
    return $tasks;
}

// ====== Helpers ======
function calculateUserFreeTime($user_id, $userTasks)
{
    $SHIFT_START = '09:00:00';
    $BREAK_MINUTES = 90;
    $TOTAL_WORK_MINUTES = (9 * 60) - $BREAK_MINUTES;
    $loginTime = loginTimestamp($user_id, true);
    $currentTime = time();
    $shiftStartToday = strtotime(date('Y-m-d') . ' ' . $SHIFT_START);
    $effectiveLoginTime = max($loginTime, $shiftStartToday);
    $totalWorkingMinutes = ($currentTime - $effectiveLoginTime) / 60;
    $totalWorkingMinutes = min($totalWorkingMinutes, $TOTAL_WORK_MINUTES);

    $totalSpentMinutes = 0;
    foreach ($userTasks as $task) {
        if (!empty($task['timespent'])) {
            if (strpos($task['timespent'], 'd') !== false) {
                list($d, $h, $m, $s) = sscanf($task['timespent'], "%dd %d:%d:%d");
                $totalSpentMinutes += ($d * 1440) + ($h * 60) + $m + ($s / 60);
            } else {
                $parts = explode(':', $task['timespent']);
                if (count($parts) >= 2) {
                    $totalSpentMinutes += ($parts[0] * 60) + $parts[1];
                    if (isset($parts[2])) {
                        $totalSpentMinutes += ($parts[2] / 60);
                    }
                }
            }
        }
    }
    return max(0, $totalWorkingMinutes - $totalSpentMinutes);
}

function formatMinutesToHours($minutes)
{
    $hours = floor($minutes / 60);
    $mins = $minutes % 60;
    return sprintf("%02d:%02d", $hours, $mins);
}

// ====== Generate Daily Report Email ======
function generateDailyReportForEmail()
{
    debugAvailableDepartments();
    $allTasks = getTodayTasksForAll('D&D Department');

    if (empty($allTasks)) {
        $allTasks = getTodayTasksAllDepartments();
        if (empty($allTasks)) {
            return '<p>No tasks found for today.</p>';
        }
        $dndTasks = [];
        foreach ($allTasks as $task) {
            if (isset($task['department_id']) && strtolower(trim($task['department_id'])) === 'd&d department') {
                $dndTasks[] = $task;
            }
        }
        if (empty($dndTasks)) {
            return '<p>No D&D Department tasks found for today.</p>';
        }
        $allTasks = $dndTasks;
    }

    $groupedTasks = [];
    foreach ($allTasks as $task) {
        if (!empty($task['user_id'])) {
            $groupedTasks[$task['user_id']][] = $task;
        }
    }

    $totalMinutesAll = 0;
    $totalFreeMinutesAll = 0;
    foreach ($groupedTasks as $uid => $userTasks) {
        foreach ($userTasks as $task) {
            $totalMinutesAll += ($task['hours'] * 60) + $task['min'];
        }
        $totalFreeMinutesAll += calculateUserFreeTime($uid, $userTasks);
    }

    $emailBody = '<div style="font-family: Arial, sans-serif;">';
    $emailBody .= '<div style="background-color: #3bac79; color: white; padding: 15px;">
        <h3 style="margin:0;">Daily Task  D&D Department Report - ' . date('F d, Y') . '</h3>
        <div style="margin-top: 10px;">
            <div><strong>Total Active Users:</strong> ' . count($groupedTasks) . '</div>
            <div><strong>Total Task Time:</strong> ' . formatMinutesToHours($totalMinutesAll) . '</div>
            <div><strong>Total Free Time:</strong> ' . formatMinutesToHours($totalFreeMinutesAll) . '</div>
        </div>
    </div>';

    $emailBody .= '<table border="1" cellspacing="0" cellpadding="8" style="width: 100%; font-size: 12px;">
        <thead style="background-color: #34495e; color: white;">
            <tr>
                <th>Employee</th>
                <th>Login Time</th>
                <th>Total Tasks</th>
                <th>Task Status</th>
                <th>Assigned Time</th>
                <th>Total Timespent</th>
                <th>Free Time</th>
                <th>Projects</th>
            </tr>
        </thead><tbody>';

    foreach ($groupedTasks as $user_id => $userTasks) {
        $getUserData = getUserData($user_id);
        $userTotalFreeMinutes = calculateUserFreeTime($user_id, $userTasks);

        // ✅ Collect raw totalTimespent (unformatted)
        $totalTimesArr = [];
        foreach ($userTasks as $task) {
            if (isset($task['totalTimespent']) && $task['totalTimespent'] !== '') {
                $totalTimesArr[] = $task['totalTimespent'];
            }
        }
        $rawTotalTimesText = !empty($totalTimesArr) ? implode('<br>', $totalTimesArr) : '0';

        $totalAssignedMinutes = 0;
        foreach ($userTasks as $task) {
            $totalAssignedMinutes += ($task['hours'] * 60) + $task['min'];
        }
        $totalAssignedFormatted = formatMinutesToHours($totalAssignedMinutes);

        $statusCounts = ['Completed' => 0, 'In Progress' => 0, 'Pending' => 0];
        $projects = [];

        foreach ($userTasks as $task) {
            if (isset($statusCounts[$task['stauts']])) {
                $statusCounts[$task['stauts']]++;
            }
            $projectName = comname($task['com_id']) . ' - ' . $task['project'];
            if (!in_array($projectName, $projects)) {
                $projects[] = $projectName;
            }
        }

        $freeTimeColor = '#27ae60';
        $freeTimeWarning = '';
        if ($userTotalFreeMinutes > 180) {
            $freeTimeColor = '#e74c3c';
            $freeTimeWarning = ' (HIGH)';
        } elseif ($userTotalFreeMinutes > 120) {
            $freeTimeColor = '#f39c12';
            $freeTimeWarning = ' (MEDIUM)';
        }

        $projectsList = implode('<br>', array_slice($projects, 0, 2));
        if (count($projects) > 2) {
            $projectsList .= '<br><small style="color: #666;">+' . (count($projects) - 2) . ' more</small>';
        }

        $emailBody .= '<tr>
            <td><strong>' . username($user_id) . '</strong><br><small>' . ($getUserData['email'] ?? 'No email') . '</small></td>
            <td style="text-align:center;">' . loginTime($user_id) . '</td>
            <td style="text-align:center;">' . count($userTasks) . '</td>
            <td style="text-align:center;">
                <div style="color:#27ae60;"><strong>' . $statusCounts['Completed'] . '</strong> Done</div>
                <div style="color:#f39c12;"><strong>' . $statusCounts['In Progress'] . '</strong> Working</div>
                <div style="color:#95a5a6;"><strong>' . $statusCounts['Pending'] . '</strong> Pending</div>
            </td>
            <td style="text-align:center;">' . $totalAssignedFormatted . '</td>
            <td style="text-align:center;">' . $rawTotalTimesText . '</td>
            <td style="text-align:center; color:' . $freeTimeColor . ';">' . formatMinutesToHours($userTotalFreeMinutes) . $freeTimeWarning . '</td>
            <td>' . $projectsList . '</td>
        </tr>';
    }

    $emailBody .= '</tbody></table></div>';
    return $emailBody;
}

// ====== Send Email ======
function sendDailyReportEmail()
{
    try {
        $reportContent = generateDailyReportForEmail();
        $mail = getMailer();
        $mail->addAddress('kashif@webexcels.com', 'D&D Manager');
        $mail->addAddress('jibran@webexcels.com', 'D&D Manager');
        $mail->addAddress('junaid@xlserp.com', 'D&D Manager');
        $mail->addAddress('web@webexcels.com', 'D&D Manager');
        $mail->addReplyTo('support@webexcels.pk', 'Reply');
        $mail->Subject = 'Daily D&D Department Task Report - ' . date('F d, Y');
        $mail->Body = '<html><body>' . $reportContent . '</body></html>';
        return $mail->send();
    } catch (Exception $e) {
        error_log("Daily Report Email Error: " . $e->getMessage());
        return false;
    }
}

// ====== Cron Runner ======
function runDailyReportCron()
{
    echo "=== Daily D&D Department Report Cron Started ===\n";
    echo "Current date: " . date('Y-m-d H:i:s') . "\n";
    global $con;

    $debugQuery = "SELECT COUNT(*) AS total FROM webxl_task_assign WHERE DATE(assign_date) = CURDATE()";
    $debugResult = mysqli_query($con, $debugQuery);
    if ($debugResult) {
        $debugData = mysqli_fetch_assoc($debugResult);
        echo "DEBUG: Total tasks assigned today: " . $debugData['total'] . "\n";
    }

    $tasks = getTodayTasksForAll('D&D Department');
    echo "DEBUG: Final count - Found " . count($tasks) . " D&D Department tasks today\n";

    $success = sendDailyReportEmail();
    echo $success ? "Email sent successfully.\n" : "Failed to send email.\n";
    echo "=== Daily Report Cron Ended ===\n\n";
}

if (php_sapi_name() === 'cli' || basename(__FILE__) == basename($_SERVER['SCRIPT_NAME'])) {
    runDailyReportCron();
}
?>
