<?php
include(__DIR__ . "/../../func.php");

use PHPMailer\PHPMailer\PHPMailer;
use PHPMailer\PHPMailer\Exception;

require __DIR__ . '/../../../assets/PHPMailer/PHPMailer/src/Exception.php';
require __DIR__ . '/../../../assets/PHPMailer/PHPMailer/src/PHPMailer.php';
require __DIR__ . '/../../../assets/PHPMailer/PHPMailer/src/SMTP.php';

// Function to get dropout status description
function getDropoutStatus($value) {
    $dropoutOptions = [
        1 => 'Basic Drop',
        2 => 'Basic Plus Drop',
        3 => 'Basic P/D',
        4 => 'Basic Plus P/D',
        5 => 'Pkg Update',
        6 => 'Drop out GGS Lite',
        7 => 'Standard Drop'
    ];
    return isset($dropoutOptions[$value]) ? $dropoutOptions[$value] : 'N/A';
}

$currentDate = date('Y-m-d');

// First get records from webxl_verify_gm with 2025+ pay_date and allowed packages
$verifyQuery = "SELECT vgm.*, c.cname as company_name 
                FROM webxl_verify_gm vgm
                LEFT JOIN webxl_company c ON vgm.com_id = c.id
                WHERE vgm.pay_date >= '2025-01-01' 
                AND vgm.package NOT IN ('Kwa', 'Ai', 'Cat')
                ORDER BY vgm.id DESC";

$verifyResult = mysqli_query($con, $verifyQuery);
$pendingRecords = [];

while ($verifyRow = mysqli_fetch_assoc($verifyResult)) {
    // Check corresponding gmaccount record for user_bv_date
    $gmQuery = "SELECT gm.*, u.name as user_name, u.email as user_email 
                FROM webxl_gmaccount gm
                LEFT JOIN webxl_user u ON gm.user_id = u.user_id
                WHERE gm.com_id = '{$verifyRow['com_id']}' 
                AND gm.user_id = '{$verifyRow['user_id']}'
                AND (gm.user_bv_date = '0000-00-00' OR gm.user_bv_date IS NULL OR gm.user_bv_date = '')";
    
    $gmResult = mysqli_query($con, $gmQuery);
    
    if (mysqli_num_rows($gmResult) > 0) {
        $gmRow = mysqli_fetch_assoc($gmResult);
        
        // Extract date from datetime format and calculate days difference
        $payDateTime = new DateTime($verifyRow['pay_date']);
        $currentDateTime = new DateTime($currentDate);
        $interval = $payDateTime->diff($currentDateTime);
        $daysDifference = $interval->days;
        
        // Include only if more than 5 days have passed
        if ($daysDifference > 5) {
            $recordData = [
                'user_id' => $verifyRow['user_id'],
                'com_id' => $verifyRow['com_id'],
                'user_name' => $gmRow['user_name'],
                'user_email' => $gmRow['user_email'],
                'company_name' => $verifyRow['company_name'],
                'package' => $verifyRow['package'],
                'method' => $verifyRow['status'],
                'pay_date' => date('m-d-Y', strtotime($verifyRow['pay_date'])), // Convert datetime to date
                'user_bv_date' => $gmRow['user_bv_date'],
                'days_difference' => $daysDifference,
                'create_date' => $verifyRow['create_date'],
                'renwal' => $verifyRow['renwal'],
                'dropout' => isset($verifyRow['dropout']) ? getDropoutStatus($verifyRow['dropout']) : 'N/A'
            ];
            
            $pendingRecords[] = $recordData;
        }
    }
}

// Group records by user for individual emails
$userRecords = [];
foreach ($pendingRecords as $record) {
    $userId = $record['user_id'];
    if (!isset($userRecords[$userId])) {
        $userRecords[$userId] = [
            'user_info' => [
                'name' => $record['user_name'],
                'email' => $record['user_email']
            ],
            'companies' => []
        ];
    }
    $userRecords[$userId]['companies'][] = $record;
}

// Send main report to team
if (count($pendingRecords) > 0) {
    $mail = new PHPMailer(true);
    
    // Server settings
    $mail->SMTPDebug = false;
    $mail->isSMTP();
    $mail->Host = 'mail.webexcels.pk';
    $mail->SMTPAuth = false;
    $mail->Username = 'support@webexcels.pk';
    $mail->Password = 'SRh9w,=%QNkzyK1F';
    $mail->SMTPAutoTLS = false;
    $mail->SMTPSecure = false;
    $mail->Port = 25;
    
    // Recipients for main report
    $mail->setFrom('support@webexcels.pk', 'User BV Pending Alert');
    // $mail->addAddress('mhabibahmadm224.uoswl@gmail.com');
    // $mail->addAddress('junaid@xlserp.com');
    $mail->addAddress('kashif@webexcels.com');
    $mail->addAddress('info@webexcels.com');
    $mail->addAddress('hurrabbas@webexcels.com');
    $mail->addAddress('arslanlhr@webexcels.com');
    // $mail->addAddress('arslan@webexcels.com');
    $mail->addReplyTo('support@webexcels.pk', 'Reply');
    $mail->CharSet = 'UTF-8';
    $mail->isHTML(true);
    
    $mail->Subject = '⚠️ Warning: User BV Pending - Updated Report';
    $mail->Body = 'Attention To All Team Members, <br><br>
                   Our updated records indicate companies with pending business verification (BV) that are overdue by more than 5 days.<br><br>
                   Please take immediate action to complete the BV process for these companies.<br><br>';
    
    $mail->Body .= '
        <table border="1" style="border-collapse: collapse; font-size: 11px; font-family: Arial, sans-serif; width: 100%;">
            <thead>
                <tr style="background-color: #17a2b8; color: white;">
                    <th>#</th>
                    <th>Company</th>
                    <th>Package</th>
                    <th>Method</th>
                    <th>Person</th>
                    <th>User Email</th>
                    <th>AB Pay Date</th>
                    <th>User BV Date</th>
                    <th>Rc/New</th>
                    <th>Days Overdue</th>
                    <th>Dropout Status</th>
                    <th>Create Date</th>
                </tr>
            </thead>
            <tbody>';
    
    $counter = 1;
    foreach ($pendingRecords as $record) {
        $renewalStatus = ($record['renwal'] == 1) ? 'New' : 'Rc';
        
        $mail->Body .= '<tr>
            <td>' . $counter . '</td>
            <td>' . htmlspecialchars($record['company_name']) . '</td>
            <td>' . htmlspecialchars($record['package']) . '</td>
            <td>' . htmlspecialchars($record['method']) . '</td>
            <td>' . htmlspecialchars($record['user_name']) . '</td>
            <td>' . htmlspecialchars($record['user_email']) . '</td>
            <td>' . $record['pay_date'] . '</td>
            <td>' . $record['user_bv_date'] . '</td>
            <td>' . $renewalStatus . '</td>
            <td>' . $record['days_difference'] . '</td>
            <td>' . $record['dropout'] . '</td>
            <td>' . $record['create_date'] . '</td>
        </tr>';
        $counter++;
    }
    
    $mail->Body .= '</tbody></table><br>
                    Total Pending Records: ' . count($pendingRecords) . '<br><br>
                    Thank you for your prompt attention to this matter.<br>';
    
    // Send main report
    if (!$mail->send()) {
        echo "Main Report - Mailer Error: " . $mail->ErrorInfo . "\n";
    } else {
        echo "Main Report Email Sent Successfully\n";
    }
    
    // Send individual emails to users
    foreach ($userRecords as $userId => $userInfo) {
        if (!empty($userInfo['user_info']['email'])) {
            $individualMail = new PHPMailer(true);
            
            // Server settings (same as main report)
            $individualMail->SMTPDebug = false;
            $individualMail->isSMTP();
            $individualMail->Host = 'mail.webexcels.pk';
            $individualMail->SMTPAuth = false;
            $individualMail->Username = 'support@webexcels.pk';
            $individualMail->Password = 'SRh9w,=%QNkzyK1F';
            $individualMail->SMTPAutoTLS = false;
            $individualMail->SMTPSecure = false;
            $individualMail->Port = 25;
            
            $individualMail->setFrom('support@webexcels.pk', 'User BV Pending Notice');
            $individualMail->addAddress($userInfo['user_info']['email'], $userInfo['user_info']['name']);
            // Add testing emails to individual reports as well
            // $individualMail->addAddress('mhabibahmadm224.uoswl@gmail.com');
            // $individualMail->addAddress('junaid@xlserp.com');
            $individualMail->addReplyTo('support@webexcels.pk', 'Reply');
            $individualMail->CharSet = 'UTF-8';
            $individualMail->isHTML(true);
            
            $individualMail->Subject = '⚠️ Action Required: Complete Your Business Verification (BV)';
            $individualMail->Body = 'Dear ' . htmlspecialchars($userInfo['user_info']['name']) . ',<br><br>
                                   We hope this message finds you well.<br><br>
                                   Our records show that you have companies with pending business verification (BV) that require immediate attention. Please complete the BV process for the following companies:<br><br>';
            
            $individualMail->Body .= '
                <table border="1" style="border-collapse: collapse; font-size: 12px; font-family: Arial, sans-serif; width: 100%;">
                    <thead>
                        <tr style="background-color: #dc3545; color: white;">
                            <th>Company Name</th>
                            <th>Package</th>
                            <th>AB Pay Date</th>
                            <th>User BV Date</th>
                            <th>Days Overdue</th>
                            <th>Status</th>
                        </tr>
                    </thead>
                    <tbody>';
            
            foreach ($userInfo['companies'] as $company) {
                $individualMail->Body .= '<tr>
                    <td>' . htmlspecialchars($company['company_name']) . '</td>
                    <td>' . htmlspecialchars($company['package']) . '</td>
                    <td>' . $company['pay_date'] . '</td>
                    <td>' . $company['user_bv_date'] . '</td>
                    <td>' . $company['days_difference'] . '</td>
                    <td>' . $company['dropout'] . '</td>
                </tr>';
            }
            
            $individualMail->Body .= '</tbody></table><br>
                                     Please complete your BV process as soon as possible to avoid any service interruptions.<br><br>
                                     If you need assistance, please contact our support team.<br><br>
                                     Best regards,<br>
                                     WebExcels Team';
            
            // Send individual email
            if (!$individualMail->send()) {
                echo "Individual Email Error for " . $userInfo['user_info']['email'] . ": " . $individualMail->ErrorInfo . "\n";
            } else {
                echo "Individual Email Sent to: " . $userInfo['user_info']['email'] . "\n";
            }
        }
    }
} else {
    echo "No pending BV records found.\n";
}
?>