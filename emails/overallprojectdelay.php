<?php
// Include required functions file
include(__DIR__ . "/../func.php");

//Import PHPMailer classes into the global namespace
use PHPMailer\PHPMailer\PHPMailer;
use PHPMailer\PHPMailer\Exception;

require __DIR__ . '/../../assets/PHPMailer/PHPMailer/src/Exception.php';
require __DIR__ . '/../../assets/PHPMailer/PHPMailer/src/PHPMailer.php';
require __DIR__ . '/../../assets/PHPMailer/PHPMailer/src/SMTP.php';

// Function to send delay notification emails
function sendDelayNotificationEmail($con, $role_id, $DepNameId)
{

    // Get delayed projects data (same logic as your display code)
    $excludedProjects = [
        'Domain Registration',
        '1 Year',
        'country Base Domain',
        'On Request (Custom Price)',
        'Pk Domain (2 Years)',
        'Hosting Plan',
        'Aluminum Hosting Plan',
        'Copper Hosting Plan',
        'Silver Hosting Plan',
        'Gold Hosting Plan',
        'Diamond Hosting Plan',
        'Platinum Hosting Plan',
        'SSL Certificate',
        'Cloud Vps Professional',
        'Cloud Vps Business'
    ];
    $excludedProjectsList = "'" . implode("','", $excludedProjects) . "'";

    // Query for delayed projects
    if ($role_id == 14 || $role_id == 57 || $role_id == 58 || $role_id == 46 || $role_id == 48 || $role_id == 55 || $role_id == 59) {
        $query_d = "SELECT webxl_create_project.pro_id,webxl_create_project.project,webxl_create_project.create_data,webxl_create_project.com_id,webxl_create_project.user_id AS pro_create_person,webxl_task_assign.id AS task_id FROM webxl_create_project
            LEFT JOIN webxl_task_assign 
            ON webxl_create_project.pro_id = webxl_task_assign.pro_id 
            WHERE webxl_create_project.pro_id != ''
            AND webxl_create_project.project NOT IN ($excludedProjectsList) AND DATE(webxl_create_project.create_data) > DATE_SUB(NOW(), INTERVAL 3 MONTH) 
            GROUP BY webxl_create_project.pro_id HAVING SUM(CASE WHEN webxl_task_assign.fy_status = 1 THEN 1 ELSE 0 END) = 0
            ORDER BY webxl_create_project.pro_id DESC";
    } else {
        $query_d = "SELECT webxl_create_project.pro_id,webxl_create_project.project,webxl_create_project.create_data,webxl_create_project.com_id,webxl_create_project.user_id AS pro_create_person,webxl_task_assign.id AS task_id FROM webxl_create_project
            LEFT JOIN webxl_quotation_services ON webxl_create_project.project = webxl_quotation_services.name
            LEFT JOIN webxl_task_assign ON webxl_create_project.pro_id = webxl_task_assign.pro_id 
            WHERE webxl_create_project.pro_id != ''
            AND webxl_create_project.project NOT IN ($excludedProjectsList) AND webxl_quotation_services.dep_id = '$DepNameId' AND DATE(webxl_create_project.create_data) > DATE_SUB(NOW(), INTERVAL 3 MONTH) 
            GROUP BY webxl_create_project.pro_id HAVING SUM(CASE WHEN webxl_task_assign.fy_status = 1 THEN 1 ELSE 0 END) = 0
            ORDER BY webxl_create_project.pro_id DESC";
    }

    $result_d = mysqli_query($con, $query_d);

    $delayedProjects = [];
    $totalDelayedProjects = 0;

    while ($row_d = mysqli_fetch_assoc($result_d)) {
        // Calculate delays for each stage (same logic as your display code)

        // HOD delays
        $HodDayDEP = json_decode(HodDayDEP_PopUp($row_d['com_id']));
        $hod_start = isset($HodDayDEP[0]->create_date) ? date('d-m-Y', strtotime($HodDayDEP[0]->create_date)) : 'N/A';
        $hod_finish = isset($HodDayDEP[0]->update_date) ? date('d-m-Y', strtotime($HodDayDEP[0]->update_date)) : 'N/A';
        $hod_result = calculateDelay($hod_start, $hod_finish, '+ 1 days');

        // VAS Doc delays
        $VASDOcDay = json_decode(VASDOcDay2($row_d['com_id'], $row_d['pro_id'], 1));
        $vas_start = isset($VASDOcDay[0]->pro_update) ? date('d-m-Y', strtotime($VASDOcDay[0]->pro_update)) : 'N/A';
        $vas_finish = isset($VASDOcDay[0]->upload_doc) ? date('d-m-Y', strtotime($VASDOcDay[0]->upload_doc)) : 'N/A';
        $vas_result = calculateDelay($vas_start, $vas_finish, '+1 days');

        // DEP approval delays
        $VASDOcDayDEP = json_decode(VASDOcDayDEP2($row_d['com_id'], $row_d['pro_id'], 1));
        $dep_app_start = isset($VASDOcDayDEP[0]->upload_doc) ? date('d-m-Y', strtotime($VASDOcDayDEP[0]->upload_doc)) : 'N/A';
        $dep_app_finish = isset($VASDOcDayDEP[0]->vfy_date) ? date('d-m-Y', strtotime($VASDOcDayDEP[0]->vfy_date)) : 'N/A';
        $dep_app_result = calculateDelay($dep_app_start, $dep_app_finish, '+ 1 days');

        // DEP not assigned delays
        $DepAssginDayDEP = json_decode(DepAssginDayDEP2($row_d['com_id'], $row_d['pro_id'], 2));
        $dep_not_assign_start = isset($DepAssginDayDEP[0]->vfy_date) ? date('d-m-Y', strtotime($DepAssginDayDEP[0]->vfy_date)) : 'N/A';
        $dep_not_assign_finish = !empty($DepAssginDayDEP[0]->assign_date) ? date('d-m-Y', strtotime($DepAssginDayDEP[0]->assign_date)) : 'N/A';
        $dep_not_assign_result = calculateDelay($dep_not_assign_start, $dep_not_assign_finish, '+ 2 days');

        // Task not started delays
        $DepAssginDayUSERSide = json_decode(DepAssginDayUSERSide2($row_d['pro_id'], 1));
        $task_not_start_start = isset($DepAssginDayUSERSide[0]->assign_date) ? date('d-m-Y', strtotime($DepAssginDayUSERSide[0]->assign_date)) : 'N/A';
        $task_not_start_finish = isset($DepAssginDayUSERSide[0]->last_update) ? date('d-m-Y', strtotime($DepAssginDayUSERSide[0]->last_update)) : 'N/A';
        $task_not_start_result = calculateDelay($task_not_start_start, $task_not_start_finish, '+ 1 days');

        // DEP not ended delays
        $Dep_Not_Assign_Qa = json_decode(Dep_Not_Assign_Qa($row_d['pro_id'], 1));
        $dep_not_end_start = isset($Dep_Not_Assign_Qa[0]->last_update) ? date('d-m-Y', strtotime($Dep_Not_Assign_Qa[0]->last_update)) : 'N/A';
        $dep_not_end_finish = isset($Dep_Not_Assign_Qa[0]->mng_date) ? date('d-m-Y', strtotime($Dep_Not_Assign_Qa[0]->mng_date)) : 'N/A';
        $dep_not_end_result = calculateDelay($dep_not_end_start, $dep_not_end_finish, '+ 1 days');

        // QA delays
        $DepAssginDayUSERSideQA = json_decode(DepAssginDayUSERSideQA2($row_d['pro_id'], 1));
        $qa_start = isset($DepAssginDayUSERSideQA[0]->mng_date) ? date('d-m-Y', strtotime($DepAssginDayUSERSideQA[0]->mng_date)) : 'N/A';
        $qa_finish = isset($DepAssginDayUSERSideQA[0]->qa_date) ? date('d-m-Y', strtotime($DepAssginDayUSERSideQA[0]->qa_date)) : 'N/A';
        $qa_result = calculateDelay($qa_start, $qa_finish, '+ 1 days');

        // Verification delays
        $DepAssginDayUSERSideVerify = json_decode(DepAssginDayUSERSideVerify2($row_d['pro_id'], 1));
        $verification_start = isset($DepAssginDayUSERSideVerify[0]->qa_date) ? date('d-m-Y', strtotime($DepAssginDayUSERSideVerify[0]->qa_date)) : 'N/A';
        $verification_finish = isset($DepAssginDayUSERSideVerify[0]->fy_date) ? date('d-m-Y', strtotime($DepAssginDayUSERSideVerify[0]->fy_date)) : 'N/A';
        $verification_result = calculateDelay($verification_start, $verification_finish, '+ 1 days');

        // Project deadline
        $qutationService = qutationService($row_d['project']);
        $min_day = isset($qutationService['min_day']) ? $qutationService['min_day'] : 0;
        $project_create_data = date('d-m-Y', strtotime($row_d['create_data']));
        $project_result = calculateDelay($project_create_data, $verification_finish, '+ ' . $min_day . ' days');

        // Check if any stage has delays
        if (
            $hod_result['delayDays'] > 0 || $vas_result['delayDays'] > 0 || $dep_app_result['delayDays'] > 0 ||
            $dep_not_assign_result['delayDays'] > 0 || $task_not_start_result['delayDays'] > 0 ||
            $dep_not_end_result['delayDays'] > 0 || $qa_result['delayDays'] > 0 ||
            $verification_result['delayDays'] > 0 || $project_result['delayDays'] > 0
        ) {

            $totalDelayedProjects++;
            $delayedProjects[] = [
                'pro_id' => $row_d['pro_id'],
                'task_id' => $row_d['task_id'],
                'project' => $row_d['project'],
                'company' => comname($row_d['com_id']),
                'create_date' => date('d-m-Y', strtotime($row_d['create_data'])),
                'person' => username($row_d['pro_create_person']),
                'department' => DepNameByid($qutationService['dep_id']),
                'delays' => [
                    'hod' => $hod_result['delayDays'] > 0 ? ['days' => $hod_result['delayDays'], 'status' => 'HOD Approval'] : null,
                    'vas_docs' => $vas_result['delayDays'] > 0 ? ['days' => $vas_result['delayDays'], 'status' => 'VAS Documents'] : null,
                    'dep_app' => $dep_app_result['delayDays'] > 0 ? ['days' => $dep_app_result['delayDays'], 'status' => 'Department Approval'] : null,
                    'dep_not_assign' => $dep_not_assign_result['delayDays'] > 0 ? ['days' => $dep_not_assign_result['delayDays'], 'status' => 'Department Not Assigned'] : null,
                    'task_not_start' => $task_not_start_result['delayDays'] > 0 ? ['days' => $task_not_start_result['delayDays'], 'status' => 'Task Not Started'] : null,
                    'dep_not_end' => $dep_not_end_result['delayDays'] > 0 ? ['days' => $dep_not_end_result['delayDays'], 'status' => 'Department Not Ended'] : null,
                    'qa_pending' => $qa_result['delayDays'] > 0 ? ['days' => $qa_result['delayDays'], 'status' => 'QA Pending'] : null,
                    'vfy_pending' => $verification_result['delayDays'] > 0 ? ['days' => $verification_result['delayDays'], 'status' => 'Verification Pending'] : null,
                    'project_deadline' => $project_result['delayDays'] > 0 ? ['days' => $project_result['delayDays'], 'status' => 'Project Deadline'] : null,
                ]
            ];
        }
    }

    // Send email if there are delayed projects
    if (!empty($delayedProjects)) {
        $emailBody = generateDelayEmailBody($delayedProjects, $totalDelayedProjects);
        return sendEmail($emailBody, $totalDelayedProjects);
    }

    return "No delayed projects found.";
}

// Function to generate HTML email body in table format
function generateDelayEmailBody($delayedProjects, $totalCount)
{
    $currentDate = date('d-M-Y');

    $emailBody = "
    <!DOCTYPE html>
    <html>
    <head>
        <style>
    body {
        font-family: Arial, sans-serif;
        margin: 0;
        padding: 15px;
        background-color: #000000ff;
        font-size: 14px;
    }
    .container {
        background-color: white;
        padding: 20px;
        border-radius: 8px;
        box-shadow: 0 2px 10px rgba(0, 0, 0, 0.1);
    }
    .header {
        text-align: center;
        margin-bottom: 20px;
    }
    .header h1 {
        color: #48aa4dff;
        margin: 0;
        font-size: 24px;
    }
    .summary {
        background-color: #fff3cd;
        padding: 12px;
        border-radius: 5px;
        margin-bottom: 20px;
        border-left: 4px solid #ffc107;
    }
    .summary h3 {
        margin: 0 0 8px 0;
        color: #856404;
        font-size: 16px;
    }
    .table-container {
        overflow-x: auto;
        margin-bottom: 20px;
    }
    table {
        width: 100%;
        border-collapse: collapse;
        font-size: 12px;
    }
    th {
        background-color: #48aa4dff;
        color: white;
        padding: 8px;
        text-align: left;
        font-weight: bold;
        white-space: nowrap;
    }
    td {
        padding: 6px 8px;
        border-bottom: 1px solid #e9ecef;
        vertical-align: top;
    }
    tr:nth-child(even) {
        background-color: #f8f9fa;
    }
    /* Removed black hover color */
    tr:hover {
        background-color: #e6ffe6;
    }
    .project-id {
        font-weight: bold;
        color: #0056b3;
    }
    .company-name {
        font-weight: 500;
    }
    /* Pure green badge */
    .delay-badge {
        background-color: #28a745;
        color: white;
        padding: 2px 6px;
        border-radius: 12px;
        font-size: 10px;
        margin: 1px;
        display: inline-block;
    }
    .delay-days {
        font-weight: bold;
        color: #28a745;
    }
    .footer {
        margin-top: 20px;
        padding-top: 15px;
        border-top: 2px solid #e9ecef;
        text-align: center;
        color: #6c757d;
    }
    .stats {
        display: flex;
        justify-content: space-around;
        margin: 15px 0;
        background-color: #f8f9fa;
        padding: 10px;
        border-radius: 5px;
    }
    .stat-item {
        text-align: center;
    }
    .stat-number {
        font-size: 18px;
        font-weight: bold;
        color: #28a745;
    }
    .stat-label {
        font-size: 11px;
        color: #6c757d;
    }
</style>

    </head>
    <body>
        <div class='container'>
            <div class='header'>
                <h1>Project Delay Report</h1>
                <p style='color: #6c757d; margin: 5px 0;'>Date: {$currentDate}</p>
            </div>
            
            <div class='summary'>
                <h3>Critical Alert</h3>
                <p style='margin: 0; font-size: 14px;'><strong>{$totalCount}</strong> projects are experiencing delays and require immediate action.</p>
            </div>";

    // Calculate delay statistics
    $delayStats = [
        'hod' => 0, 'vas_docs' => 0, 'dep_app' => 0, 'dep_not_assign' => 0,
        'task_not_start' => 0, 'dep_not_end' => 0, 'qa_pending' => 0, 'vfy_pending' => 0, 'project_deadline' => 0
    ];
    
    foreach ($delayedProjects as $project) {
        foreach ($project['delays'] as $key => $delay) {
            if ($delay !== null) {
                $delayStats[$key]++;
            }
        }
    }

    $emailBody .= "
            <div class='stats'>
                <div class='stat-item'><div class='stat-number'>{$delayStats['hod']}</div><div class='stat-label'>HOD</div></div>
                <div class='stat-item'><div class='stat-number'>{$delayStats['vas_docs']}</div><div class='stat-label'>VAS Docs</div></div>
                <div class='stat-item'><div class='stat-number'>{$delayStats['dep_app']}</div><div class='stat-label'>Dep App</div></div>
                <div class='stat-item'><div class='stat-number'>{$delayStats['dep_not_assign']}</div><div class='stat-label'>Not Assigned</div></div>
                <div class='stat-item'><div class='stat-number'>{$delayStats['task_not_start']}</div><div class='stat-label'>Not Started</div></div>
                <div class='stat-item'><div class='stat-number'>{$delayStats['qa_pending']}</div><div class='stat-label'>QA Pending</div></div>
                <div class='stat-item'><div class='stat-number'>{$delayStats['vfy_pending']}</div><div class='stat-label'>Verification</div></div>
                <div class='stat-item'><div class='stat-number'>{$delayStats['project_deadline']}</div><div class='stat-label'>Deadline</div></div>
            </div>
            
            <div class='table-container'>
                <table>
                    <thead>
                        <tr>
                            <th>Project Created Date</th>
                            <th>Company</th>
                            <th>Project ID</th>
                            <th>Project Name</th>
                            <th>Department</th>
                            <th>Delayed Stages</th>
                        </tr>
                    </thead>
                    <tbody>";

    $projectNumber = 1;
    foreach ($delayedProjects as $project) {
        $delayBadges = '';
        foreach ($project['delays'] as $delay) {
            if ($delay !== null) {
                $delayBadges .= "<span class='delay-badge'>{$delay['status']}: {$delay['days']}d</span> ";
            }
        }

        $emailBody .= "
                        <tr>
                             <td>{$project['create_date']}</td>
                            <td class='company-name'>{$project['company']}</td>
                            <td>{$projectNumber}</td>
                            <td>{$project['project']}</td> 
                            <td>{$project['department']}</td>
                            <td>{$delayBadges}</td>
                        </tr>";
        $projectNumber++;
    }

    $emailBody .= "
                    </tbody>
                </table>
            </div>
            
            <div class='footer'>
                <p><strong>Action Required:</strong> Please review these delayed projects immediately and take corrective measures.</p>
                <p style='font-size: 12px;'>Automated Report | Web Excels Project Management System | Generated: {$currentDate}</p>
            </div>
        </div>
    </body>
    </html>";

    return $emailBody;
}

// Function to send email using PHPMailer
function sendEmail($emailBody, $totalDelayedProjects)
{
    $mail = new PHPMailer(true);

    try {
        // Server settings
        $mail->SMTPDebug = false;                      //Enable verbose debug output
        $mail->isSMTP();                                            //Send using SMTP
        $mail->Host       = 'mail.webexcels.pk';                     //Set the SMTP server to send through
        $mail->SMTPAuth   = false;                                   //Enable SMTP authentication
        $mail->Username   = 'support@webexcels.pk';                     //SMTP username
        $mail->Password   = 'SRh9w,=%QNkzyK1F';                               //SMTP password
        // $mail->SMTPSecure = PHPMailer::ENCRYPTION_SMTPS;            //Enable implicit TLS encryption
        $mail->SMTPAutoTLS = false;
        $mail->SMTPSecure = false;         //Enable implicit TLS encryption
        $mail->Port       = 25;

        // Recipients
        $mail->setFrom('support@webexcels.com', 'Web Excels Project Management');
         $mail->addAddress('info@webexcels.com', 'CEO');
         $mail->addAddress('kashif@webexcels.com', 'HOD');
         $mail->addAddress('support@webexcels.com', 'Project Manager');
         $mail->addReplyTo('support@webexcels.com', 'Web Excels Support');
        // $mail->addAddress('faheem@webexcels.com', 'Project Manager');

        // Content
        $mail->isHTML(true);
        $mail->Subject = "URGENT: {$totalDelayedProjects} Projects Delayed - Action Required - " . date('d-M-Y');
        $mail->Body = $emailBody;
        $mail->AltBody = "There are {$totalDelayedProjects} delayed projects that require immediate attention. Please check the project management system for details.";

        $mail->send();
        return "Delay notification email sent successfully! {$totalDelayedProjects} delayed projects reported.";
    } catch (Exception $e) {
        return "Message could not be sent. Mailer Error: {$mail->ErrorInfo}";
    }
}

// Initialize database connection and required variables
$con = mysqli_connect("localhost", "drm", "XUPUCCbOef33P18", "ndrm");
if (mysqli_connect_errno()) {
    echo "Failed to connect to MySQL: " . mysqli_connect_error();
    exit();
}

// For now, let's add a basic function check
function checkRequiredFunctions()
{
    $required_functions = [
        'userRoleDep',
        'DepName',
        'calculateDelay',
        'HodDayDEP_PopUp',
        'VASDOcDay2',
        'comname',
        'username',
        'DepNameByid',
        'qutationService'
    ];

    $missing_functions = [];
    foreach ($required_functions as $function) {
        if (!function_exists($function)) {
            $missing_functions[] = $function;
        }
    }

    if (!empty($missing_functions)) {
        echo "Missing required functions: " . implode(', ', $missing_functions) . "\n";
        echo "Please include the files that contain these functions.\n";
        return false;
    }
    return true;
}

// Check if all required functions are available
if (!checkRequiredFunctions()) {
    exit("Required functions not found. Please check your includes.");
}

// Set your role_id and department ID - adjust these values
$role_id = 14; // Set your actual role ID
$userRoleDep = userRoleDep($role_id);
$DepNameId = DepName($userRoleDep);

// Usage: Call this function to send delay notifications
$result = sendDelayNotificationEmail($con, $role_id, $DepNameId);
echo $result;

// Close database connection
mysqli_close($con);
?>