<?php
// Set error reporting for debugging
error_reporting(E_ALL);
ini_set('display_errors', 1);

// Fix for REQUEST_METHOD error in included files
if (!isset($_SERVER['REQUEST_METHOD'])) {
    $_SERVER['REQUEST_METHOD'] = 'CLI';
}

// Fix for other common CLI missing variables
if (!isset($_SERVER['HTTP_HOST'])) {
    $_SERVER['HTTP_HOST'] = 'localhost';
}
if (!isset($_SERVER['REQUEST_URI'])) {
    $_SERVER['REQUEST_URI'] = '/';
}
if (!isset($_SERVER['SCRIPT_NAME'])) {
    $_SERVER['SCRIPT_NAME'] = __FILE__;
}
if (!isset($_SERVER['SERVER_NAME'])) {
    $_SERVER['SERVER_NAME'] = 'localhost';
}

// Database connection with error handling
$conn = mysqli_connect("localhost", "drm", "XUPUCCbOef33P18", "ndrm");
if (!$conn) {
    error_log("Database connection failed: " . mysqli_connect_error());
    die("Database connection failed: " . mysqli_connect_error());
}

// Set global $con variable that may be used in func.php
$con = $conn;
$GLOBALS['con'] = $conn; // Ensure global access

// Verify connection before proceeding
if (!mysqli_ping($conn)) {
    error_log("Database connection is not active");
    die("Database connection is not active");
}

// Log successful connection
error_log("Database connection established successfully");

// Now include other files AFTER setting up the database connection
if (file_exists(__DIR__ ."/../func.php")) {
    include(__DIR__ ."/../func.php");
    error_log("func.php included successfully");
} else {
    error_log("Warning: func.php not found at " . __DIR__ ."/../func.php");
}

// PHPMailer setup
use PHPMailer\PHPMailer\PHPMailer;
use PHPMailer\PHPMailer\Exception;

require __DIR__ .'/../../assets/PHPMailer/PHPMailer/src/Exception.php';
require __DIR__ .'/../../assets/PHPMailer/PHPMailer/src/PHPMailer.php';
require __DIR__ .'/../../assets/PHPMailer/PHPMailer/src/SMTP.php';

/**
 * Check late attendance and send notification emails to late users
 * 
 * @param mysqli $connection Database connection
 * @return string 'send' if emails sent successfully, error message otherwise
 */
function check_late_attendance_and_notify($connection) {
    // Validate connection parameter
    if (!$connection || !($connection instanceof mysqli)) {
        error_log("Invalid database connection passed to function");
        return "Error: Invalid database connection";
    }
    
    // Test connection
    if (!mysqli_ping($connection)) {
        error_log("Database connection is not active in function");
        return "Error: Database connection is not active";
    }
    
    // Set global connection for any functions that might need it
    $GLOBALS['con'] = $connection;
    
    // Current date in Y-m-d format
    $current_date = date('Y-m-d');
    
    // Default late time threshold
    $default_late_time = '09:11:00';
    
    // Special employees with 10:10 AM threshold (Lahore branch)
    $special_employees = array(
        'Muhammad Habib Ahmed',
        'Muhammad Nouman Khalid', 
        'Fahad bin Khalid',
        'Muhammad Junaid',
        'Abdul Rauf',
        'Arslan Aslam',
        'Muhammad Umer Razzaq',
        'Salman Khan',
        'Syed Fazeen Ali',
        'Rana Ali Zeeshan',
        'Shahriyar Masih'
    );
    $special_late_time = '10:11:00';
    
    try {
        // Get all users from webxl_user table
        $query = "SELECT user_id, name, email, branch FROM webxl_user";
        error_log("Executing query: $query");
        
        $result = mysqli_query($connection, $query);
        
        if (!$result) {
            $error_msg = mysqli_error($connection);
            error_log("Database query failed: " . $error_msg);
            throw new Exception("Database query failed: " . $error_msg);
        }
        
        $late_users = array(); // Array to store late users for email
        
        // Log the number of users found for debugging
        $user_count = mysqli_num_rows($result);
        error_log("Found $user_count users to check for late attendance");
        
        if ($user_count == 0) {
            error_log("No users found in webxl_user table");
            return "No users found in database";
        }
        
        // Loop through each user
        while ($user = mysqli_fetch_assoc($result)) {
            $user_id = $user['user_id'];
            $user_name = $user['name'];
            $user_email = $user['email'];
            $user_branch = $user['branch'];
            $is_late = false;
            $check_in_time = '';
            $attendance_source = ''; // Track which system recorded the attendance
            
            // Determine late time threshold for this user
            $late_time = $default_late_time;
            $is_special_employee = false;
            
            // Check if this user is in the special employees list
            foreach ($special_employees as $special_name) {
                if (stripos($user_name, $special_name) !== false || stripos($special_name, $user_name) !== false) {
                    $late_time = $special_late_time;
                    $is_special_employee = true;
                    error_log("Special employee detected: $user_name - Using late time: $late_time");
                    break;
                }
            }
            
            // Use prepared statements to prevent SQL injection
            $attendance_query = "SELECT timeIn FROM webxl_attendance WHERE user_id = ? AND date = ?";
            $stmt = mysqli_prepare($connection, $attendance_query);
            
            if (!$stmt) {
                error_log("Failed to prepare attendance query: " . mysqli_error($connection));
                continue;
            }
            
            mysqli_stmt_bind_param($stmt, "ss", $user_id, $current_date);
            mysqli_stmt_execute($stmt);
            $attendance_result = mysqli_stmt_get_result($stmt);
            
            if ($attendance_result && mysqli_num_rows($attendance_result) > 0) {
                // User has attendance record for today
                $attendance = mysqli_fetch_assoc($attendance_result);
                $check_in_time = $attendance['timeIn'];
                
                // Check if check-in time is later than the applicable late time
                if (strtotime($check_in_time) > strtotime($late_time)) {
                    $is_late = true;
                    $attendance_source = 'DRM System'; // This is from the DRM system
                    $threshold_display = date('g:i A', strtotime($late_time));
                    error_log("User $user_name is late based on attendance record. Check-in time: $check_in_time, Threshold: $threshold_display");
                }
            } else {
                // No attendance record, check log history
                $log_query = "SELECT log_date FROM webxl_log_history 
                            WHERE user_id = ? 
                            AND DATE(log_date) = ? 
                            AND TIME(log_date) > ? 
                            ORDER BY log_date ASC LIMIT 1";
                $log_stmt = mysqli_prepare($connection, $log_query);
                
                if ($log_stmt) {
                    mysqli_stmt_bind_param($log_stmt, "sss", $user_id, $current_date, $late_time);
                    mysqli_stmt_execute($log_stmt);
                    $log_result = mysqli_stmt_get_result($log_stmt);
                    
                    if ($log_result && mysqli_num_rows($log_result) > 0) {
                        $log_history = mysqli_fetch_assoc($log_result);
                        $is_late = true;
                        $check_in_time = date('H:i:s', strtotime($log_history['log_date']));
                        $attendance_source = 'Thumbprint Machine'; // This is from the biometric thumbprint machine
                        $threshold_display = date('g:i A', strtotime($late_time));
                        error_log("User $user_name is late based on log history. Check-in time: $check_in_time, Threshold: $threshold_display");
                    }
                    mysqli_stmt_close($log_stmt);
                }
            }
            
            mysqli_stmt_close($stmt);
            
            // If user is late, add to late users array
            if ($is_late) {
                // Calculate minutes late based on their specific threshold
                $minutes_late = round((strtotime($check_in_time) - strtotime($late_time)) / 60);
                
                // Add user to late users array
                $late_users[] = array(
                    'name' => $user_name,
                    'email' => $user_email,
                    'check_in_time' => $check_in_time,
                    'minutes_late' => $minutes_late,
                    'branch' => $user_branch,
                    'attendance_source' => $attendance_source,
                    'late_threshold' => $late_time, // Store the threshold used
                    'is_special_employee' => $is_special_employee // Track if special employee
                );
            }
        }
        
        // Send emails to late users and summary report
        if (!empty($late_users)) {
            error_log("Found " . count($late_users) . " late users. Sending emails...");
            
            // Send individual notifications to each late user
            $individual_result = send_late_notification_emails($late_users);
            
            // Send summary report to management
            $summary_result = send_summary_report_email($late_users);
            
            // Send branch-specific reports
            $branch_result = send_branch_specific_reports($late_users);
            
            return $individual_result . " | " . $summary_result . " | " . $branch_result;
        }
        
        error_log("No late users found for $current_date");
        return 'No late users found';
        
    } catch (Exception $e) {
        // Log error
        error_log("Error in check_late_attendance_and_notify: " . $e->getMessage());
        return "Error: " . $e->getMessage();
    }
}

/**
 * Send late notification emails to users
 * 
 * @param array $late_users Array of late user data
 * @return string 'send' if emails sent successfully, error message otherwise
 */
function send_late_notification_emails($late_users) {
    try {
        $mail = new PHPMailer(true);
        
        // Server settings
        $mail->SMTPDebug = 0;  // Reduced debug level for cron jobs
        $mail->isSMTP();
        $mail->Host       = 'mail.webexcels.pk';
        $mail->SMTPAuth   = false;  // No authentication
        $mail->Username   = 'support@webexcels.pk';
        $mail->Password   = 'SRh9w,=%QNkzyK1F';
        $mail->SMTPAutoTLS = false;
        $mail->SMTPSecure = false;
        $mail->Port       = 25;
        
        // Sender
        $mail->setFrom('support@webexcels.pk', 'WebExcels HR Attendace Notification');
        $mail->addReplyTo('support@webexcels.pk', 'WebExcels HR');
        $mail->addReplyTo('info@webexcels.pk', 'WebExcels HR');
        $mail->addReplyTo('kashif@webexcels.pk', 'WebExcels HR');
        $mail->addReplyTo('arslanlhr@webexcels.com', 'WebExcels HR');
        $mail->addReplyTo('asif@webexcels.com', 'WebExcels HR');
        
        // Content settings
        $mail->isHTML(true);
        $mail->Subject = 'Late Attendance Notification';
        
        $emails_sent = 0;
        
        // Send individual emails to each late user
        foreach ($late_users as $user) {
            try {
                // Clear all recipients first
                $mail->clearAddresses();
                
                // Validate email address
                if (!filter_var($user['email'], FILTER_VALIDATE_EMAIL)) {
                    error_log("Invalid email address for user {$user['name']}: {$user['email']}");
                    continue;
                }
                
                // Add recipient
                $mail->addAddress($user['email'], $user['name']);
                
                // Format check-in time for display
                $formatted_time = date("h:i A", strtotime($user['check_in_time']));
                
                // Format expected time based on user's threshold
                $expected_time = isset($user['late_threshold']) ? 
                    date("g:i A", strtotime($user['late_threshold'])) : '9:11 AM';
                
                // Create email content
                $mail->Body = '
                <!DOCTYPE html>
                <html lang="en">
                <head>
                    <meta charset="UTF-8">
                    <meta name="viewport" content="width=device-width, initial-scale=1.0">
                    <title>Late Attendance Notification</title>
                    <style>
                        body {
                            font-family: Arial, sans-serif;
                            line-height: 1.6;
                            color: #333333;
                        }
                        .container {
                            max-width: 600px;
                            margin: 0 auto;
                            padding: 20px;
                            border: 1px solid #dddddd;
                            border-radius: 5px;
                        }
                        .header {
                            background-color: #f8f8f8;
                            padding: 15px;
                            text-align: center;
                            border-bottom: 2px solid #dddddd;
                        }
                        .content {
                            padding: 20px 0;
                        }
                        .highlight {
                            font-weight: bold;
                            color: #cc0000;
                        }
                        .attendance-type {
                            font-weight: bold;
                            color: #cc0000;
                            background-color: #ffeeee;
                            padding: 3px 6px;
                            border-radius: 3px;
                        }
                        .footer {
                            font-size: 12px;
                            text-align: center;
                            margin-top: 20px;
                            color: #777777;
                        }
                    </style>
                </head>
                <body>
                    <div class="container">
                        <div class="header">
                            <h2>Late Attendance Notification</h2>
                        </div>
                        <div class="content">
                            <p>Dear <strong>' . htmlspecialchars($user['name']) . '</strong>,</p>
                            
                            <p>Our records indicate that you arrived at <span class="highlight">' . $formatted_time . '</span> today, which is 
                            <span class="highlight">' . $user['minutes_late'] . ' minutes</span> later than the expected arrival time of ' . $expected_time . '.</p>
                            
                            <p>This late attendance was recorded in the <span class="attendance-type">' . htmlspecialchars($user['attendance_source']) . '</span>.</p>
                            
                            <p>Regular and punctual attendance is essential for maintaining workplace productivity and demonstrating professionalism. 
                            Please make necessary arrangements to arrive on time in the future.</p>
                            
                            <p>If you believe this is an error or have any questions, please contact your branch manager.</p>
                            
                            <p>Thank you for your understanding and cooperation.</p>
                            
                            <p>Best regards,<br>
                            HR Department<br>
                            WebExcels</p>
                        </div>
                        <div class="footer">
                            <p>This is an automated notification. Please do not reply to this email.</p>
                        </div>
                    </div>
                </body>
                </html>
                ';
                
                // Send email
                $mail->send();
                $emails_sent++;
                
                // Log email sent
                error_log("Late notification email sent to {$user['name']} ({$user['email']}). Check-in time: {$user['check_in_time']}, Minutes late: {$user['minutes_late']}, System: {$user['attendance_source']}, Threshold: $expected_time");
            
            } catch (Exception $e) {
                // Log individual email failure but continue with others
                error_log("Failed to send email to {$user['email']}: " . $mail->ErrorInfo);
            }
        }
        
        if ($emails_sent > 0) {
            return "send ($emails_sent emails sent)";
        } else {
            return "Failed to send any emails";
        }
        
    } catch (Exception $e) {
        error_log("Mailer Error: " . (isset($mail) ? $mail->ErrorInfo : $e->getMessage()));
        return "Mailer Error: " . (isset($mail) ? $mail->ErrorInfo : $e->getMessage());
    }
}

/**
 * Send summary report email to management
 * 
 * @param array $late_users Array of late user data
 * @return string 'Summary report sent' if email sent successfully, error message otherwise
 */
function send_summary_report_email($late_users) {
    try {
        $mail = new PHPMailer(true);
        
        // Server settings
        $mail->SMTPDebug = 0;  // Reduced debug level for cron jobs
        $mail->isSMTP();
        $mail->Host       = 'mail.webexcels.pk';
        $mail->SMTPAuth   = false;  // No authentication
        $mail->Username   = 'support@webexcels.pk';
        $mail->Password   = 'SRh9w,=%QNkzyK1F';
        $mail->SMTPAutoTLS = false;
        $mail->SMTPSecure = false;
        $mail->Port       = 25;
        
        // Sender
        $mail->setFrom('support@webexcels.pk', 'WebExcels HR');
        $mail->addReplyTo('support@webexcels.pk', 'WebExcels HR');
        
        // Recipients
        $mail->clearAddresses();
        $mail->addAddress('info@webexcels.com', 'WebExcels Management');
     	$mail->addAddress('developerwebsite04@gmail.com', 'WebExcels Developer team');
        
        // Content settings
        $mail->isHTML(true);
        $mail->Subject = 'Daily Late Attendance Report - ' . date('Y-m-d');
        
        // Generate HTML table of late users
        $current_date = date('Y-m-d');
        $table_rows = '';
        
        // Group late users by branch
        $branches = array();
        foreach ($late_users as $user) {
            $branch = $user['branch'] ?: 'Unknown Branch';
            if (!isset($branches[$branch])) {
                $branches[$branch] = array();
            }
            $branches[$branch][] = $user;
        }
        
        // Sort branches by name
        ksort($branches);
        
        // Generate table rows for each branch
        foreach ($branches as $branch_name => $branch_users) {
            // Add branch header
            $table_rows .= '
            <tr>
                <td colspan="5" style="background-color: #f0f0f0; font-weight: bold; padding: 8px;">
                    Branch: ' . htmlspecialchars($branch_name) . ' - ' . count($branch_users) . ' late employee(s)
                </td>
            </tr>';
            
            // Sort users by minutes late (descending)
            usort($branch_users, function($a, $b) {
                return $b['minutes_late'] - $a['minutes_late'];
            });
            
            // Add rows for each user in this branch
            $counter = 1;
            foreach ($branch_users as $user) {
                $formatted_time = date("h:i A", strtotime($user['check_in_time']));
                $expected_time = isset($user['late_threshold']) ? 
                    date("g:i A", strtotime($user['late_threshold'])) : '9:11 AM';
                
                $row_class = ($counter % 2 == 0) ? 'even-row' : 'odd-row';
                $minutes_class = ($user['minutes_late'] > 30) ? 'severe-late' : (($user['minutes_late'] > 15) ? 'moderate-late' : 'minor-late');
                
                // Add special employee indicator
                $special_indicator = isset($user['is_special_employee']) && $user['is_special_employee'] ? 
                    ' <span style="color: #4a76a8; font-size: 11px;">(10:11 AM)</span>' : '';
                
                $table_rows .= '
                <tr class="' . $row_class . '">
                    <td>' . $counter . '</td>
                    <td>' . htmlspecialchars($user['name']) . $special_indicator . '</td>
                    <td>' . htmlspecialchars($user['email']) . '</td>
                    <td>' . $formatted_time . '</td>
                    <td class="' . $minutes_class . '">' . $user['minutes_late'] . ' minutes</td>
                </tr>';
                
                $counter++;
            }
        }
        
        // Create email content
        $mail->Body = '
        <!DOCTYPE html>
        <html lang="en">
        <head>
            <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>Daily Late Attendance Report</title>
            <style>
                body {
                    font-family: Arial, sans-serif;
                    line-height: 1.6;
                    color: #333333;
                }
                .container {
                    max-width: 800px;
                    margin: 0 auto;
                    padding: 20px;
                    border: 1px solid #dddddd;
                    border-radius: 5px;
                }
                .header {
                    background-color: #f8f8f8;
                    padding: 15px;
                    text-align: center;
                    border-bottom: 2px solid #dddddd;
                }
                .content {
                    padding: 20px 0;
                }
                table {
                    width: 100%;
                    border-collapse: collapse;
                    margin: 20px 0;
                }
                th {
                    background-color: #4a76a8;
                    color: white;
                    padding: 10px;
                    text-align: left;
                }
                td {
                    padding: 8px;
                    border-bottom: 1px solid #dddddd;
                }
                .odd-row {
                    background-color: #f9f9f9;
                }
                .even-row {
                    background-color: #ffffff;
                }
                .minor-late {
                    color: #ff9933;
                }
                .moderate-late {
                    color: #cc6600;
                    font-weight: bold;
                }
                .severe-late {
                    color: #cc0000;
                    font-weight: bold;
                }
                .summary {
                    margin-top: 20px;
                    padding: 15px;
                    background-color: #f8f8f8;
                    border-radius: 5px;
                }
                .footer {
                    font-size: 12px;
                    text-align: center;
                    margin-top: 20px;
                    color: #777777;
                }
            </style>
        </head>
        <body>
            <div class="container">
                <div class="header">
                    <h2>Daily Late Attendance Report</h2>
                    <p>' . $current_date . '</p>
                </div>
                <div class="content">
                    <p>Dear Management,</p>
                    
                    <p>This is an automated report of employees who arrived late today. A total of <strong>' . count($late_users) . '</strong> employees were late.</p>
                    
                    <table>
                        <thead>
                            <tr>
                                <th>#</th>
                                <th>Name</th>
                                <th>Email</th>
                                <th>Check-in Time</th>
                                <th>Minutes Late</th>
                            </tr>
                        </thead>
                        <tbody>
                            ' . $table_rows . '
                        </tbody>
                    </table>
                    
                    <div class="summary">
                        <h3>Summary</h3>
                        <p>Total Late Employees: <strong>' . count($late_users) . '</strong></p>
                        <p>Report Generated: <strong>' . date('Y-m-d H:i:s') . '</strong></p>
                    </div>
                    
                    <p>Individual notification emails have been sent to each late employee.</p>
                    
                    <p>Best regards,<br>
                   Development Team<br>
                    WebExcels</p>
                </div>
                <div class="footer">
                    <p>This is an automated report. Please do not reply to this email.</p>
                </div>
            </div>
        </body>
        </html>
        ';
        
        // Send email
        $mail->send();
        
        // Log email sent
        error_log("Late attendance summary report sent to info@webexcels.com with " . count($late_users) . " late users");
        
        return "Summary report sent";
        
    } catch (Exception $e) {
        error_log("Summary Report Mailer Error: " . (isset($mail) ? $mail->ErrorInfo : $e->getMessage()));
        return "Summary Report Error: " . (isset($mail) ? $mail->ErrorInfo : $e->getMessage());
    }
}

/**
 * Send branch-specific reports to branch managers
 * 
 * @param array $late_users Array of late user data
 * @return string Status message about branch reports sent
 */
function send_branch_specific_reports($late_users) {
    // Branch manager email mapping
    $branch_managers = array(
        'lahore' => 'rehan@webexcels.com',
        'sialkot' => 'kashif@webexcels.com'
    );
    
    // Group users by branch
    $branches = array();
    foreach ($late_users as $user) {
        $branch = strtolower(trim($user['branch'] ?: 'unknown'));
        if (!isset($branches[$branch])) {
            $branches[$branch] = array();
        }
        $branches[$branch][] = $user;
    }
    
    $reports_sent = 0;
    $total_branches = 0;
    
    // Send report for each branch that has a manager
    foreach ($branches as $branch_name => $branch_users) {
        if (isset($branch_managers[$branch_name])) {
            $total_branches++;
            $manager_email = $branch_managers[$branch_name];
            
            $result = send_branch_report($branch_name, $branch_users, $manager_email);
            if (strpos($result, 'sent') !== false) {
                $reports_sent++;
            }
        }
    }
    
    return "Branch reports: $reports_sent/$total_branches sent";
}

/**
 * Send individual branch report to branch manager
 * 
 * @param string $branch_name Name of the branch
 * @param array $branch_users Array of late users for this branch
 * @param string $manager_email Email of branch manager
 * @return string Status message
 */
function send_branch_report($branch_name, $branch_users, $manager_email) {
    try {
        $mail = new PHPMailer(true);
        
        // Server settings
        $mail->SMTPDebug = 0;
        $mail->isSMTP();
        $mail->Host       = 'mail.webexcels.pk';
        $mail->SMTPAuth   = false;
        $mail->Username   = 'support@webexcels.pk';
        $mail->Password   = 'SRh9w,=%QNkzyK1F';
        $mail->SMTPAutoTLS = false;
        $mail->SMTPSecure = false;
        $mail->Port       = 25;
        
        // Sender
        $mail->setFrom('support@webexcels.pk', 'WebExcels HR');
        $mail->addReplyTo('support@webexcels.pk', 'WebExcels HR');
        
        // Recipients
        $mail->clearAddresses();
        $mail->addAddress($manager_email, ucfirst($branch_name) . ' Branch Manager');
        
        // Content settings
        $mail->isHTML(true);
        $mail->Subject = ucfirst($branch_name) . ' Branch - Late Attendance Report - ' . date('Y-m-d');
        
        // Generate HTML table for this branch
        $current_date = date('Y-m-d');
        $table_rows = '';
        
        // Sort users by minutes late (descending)
        usort($branch_users, function($a, $b) {
            return $b['minutes_late'] - $a['minutes_late'];
        });
        
        // Generate table rows
        $counter = 1;
        foreach ($branch_users as $user) {
            $formatted_time = date("h:i A", strtotime($user['check_in_time']));
            $expected_time = isset($user['late_threshold']) ? 
                date("g:i A", strtotime($user['late_threshold'])) : '9:11 AM';
            
            $row_class = ($counter % 2 == 0) ? 'even-row' : 'odd-row';
            $minutes_class = ($user['minutes_late'] > 30) ? 'severe-late' : (($user['minutes_late'] > 15) ? 'moderate-late' : 'minor-late');
            
            // Add special employee indicator
            $special_indicator = isset($user['is_special_employee']) && $user['is_special_employee'] ? 
                ' <span style="color: #4a76a8; font-size: 11px;">(Expected: ' . $expected_time . ')</span>' : '';
            
            $table_rows .= '
            <tr class="' . $row_class . '">
                <td>' . $counter . '</td>
                <td>' . htmlspecialchars($user['name']) . $special_indicator . '</td>
                <td>' . htmlspecialchars($user['email']) . '</td>
                <td>' . $formatted_time . '</td>
                <td class="' . $minutes_class . '">' . $user['minutes_late'] . ' minutes</td>
                <td>' . htmlspecialchars($user['attendance_source']) . '</td>
            </tr>';
            
            $counter++;
        }
        
        // Create email content
        $mail->Body = '
        <!DOCTYPE html>
        <html lang="en">
        <head>
            <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>' . ucfirst($branch_name) . ' Branch Late Attendance Report</title>
            <style>
                body {
                    font-family: Arial, sans-serif;
                    line-height: 1.6;
                    color: #333333;
                }
                .container {
                    max-width: 800px;
                    margin: 0 auto;
                    padding: 20px;
                    border: 1px solid #dddddd;
                    border-radius: 5px;
                }
                .header {
                    background-color: #f8f8f8;
                    padding: 15px;
                    text-align: center;
                    border-bottom: 2px solid #dddddd;
                }
                .branch-header {
                    background-color: #4a76a8;
                    color: white;
                    padding: 10px;
                    text-align: center;
                    margin-bottom: 15px;
                    border-radius: 5px;
                }
                .content {
                    padding: 20px 0;
                }
                table {
                    width: 100%;
                    border-collapse: collapse;
                    margin: 20px 0;
                }
                th {
                    background-color: #4a76a8;
                    color: white;
                    padding: 10px;
                    text-align: left;
                }
                td {
                    padding: 8px;
                    border-bottom: 1px solid #dddddd;
                }
                .odd-row {
                    background-color: #f9f9f9;
                }
                .even-row {
                    background-color: #ffffff;
                }
                .minor-late {
                    color: #ff9933;
                    font-weight: bold;
                }
                .moderate-late {
                    color: #cc6600;
                    font-weight: bold;
                }
                .severe-late {
                    color: #cc0000;
                    font-weight: bold;
                }
                .summary {
                    margin-top: 20px;
                    padding: 15px;
                    background-color: #f8f8f8;
                    border-radius: 5px;
                }
                .footer {
                    font-size: 12px;
                    text-align: center;
                    margin-top: 20px;
                    color: #777777;
                }
            </style>
        </head>
        <body>
            <div class="container">
                <div class="header">
                    <h2>Late Attendance Report</h2>
                    <p>' . $current_date . '</p>
                </div>
                <div class="branch-header">
                    <h3>' . ucfirst($branch_name) . ' Branch</h3>
                </div>
                <div class="content">
                    <p>Dear ' . ucfirst($branch_name) . ' Branch Manager,</p>
                    
                    <p>This is your branch-specific late attendance report for today. A total of <strong>' . count($branch_users) . '</strong> employees from your branch were late.</p>
                    
                    <table>
                        <thead>
                            <tr>
                                <th>#</th>
                                <th>Employee Name</th>
                                <th>Email</th>
                                <th>Check-in Time</th>
                                <th>Minutes Late</th>
                                <th>System</th>
                            </tr>
                        </thead>
                        <tbody>
                            ' . $table_rows . '
                        </tbody>
                    </table>
                    
                    <div class="summary">
                        <h3>Branch Summary</h3>
                        <p>Branch: <strong>' . ucfirst($branch_name) . '</strong></p>
                        <p>Total Late Employees: <strong>' . count($branch_users) . '</strong></p>
                        <p>Report Generated: <strong>' . date('Y-m-d H:i:s') . '</strong></p>
                    </div>
                    
                    <p>Please follow up with the above employees regarding their late attendance. Individual notification emails have also been sent to each employee.</p>
                    
                    <p>Best regards,<br>
                    HR Department<br>
                    WebExcels</p>
                </div>
                <div class="footer">
                    <p>This is an automated report. Please do not reply to this email.</p>
                </div>
            </div>
        </body>
        </html>
        ';
        
        // Send email
        $mail->send();
        
        // Log email sent
        error_log("Branch report sent to " . ucfirst($branch_name) . " manager ($manager_email) with " . count($branch_users) . " late users");
        
        return ucfirst($branch_name) . " report sent";
        
    } catch (Exception $e) {
        error_log("Branch Report Error for $branch_name: " . (isset($mail) ? $mail->ErrorInfo : $e->getMessage()));
        return "Branch Report Error for $branch_name: " . (isset($mail) ? $mail->ErrorInfo : $e->getMessage());
    }
}

// Log script start for debugging
error_log("Running attendance notification script on " . date('Y-m-d H:i:s'));

// Verify database connection before calling function
if (!$conn || !mysqli_ping($conn)) {
    error_log("Database connection failed before calling main function");
    echo "Error: Database connection failed";
    exit(1);
}

// Log successful database verification
error_log("Database connection verified successfully before calling main function");

// Execute the function with the connection explicitly passed
$result = check_late_attendance_and_notify($conn);
echo $result;
error_log("Attendance notification result: $result");

// Close database connection
mysqli_close($conn);
error_log("Database connection closed successfully");
?>