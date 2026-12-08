<?php
/**
 * Attendance Processing Cron Job
 * This script processes daily attendance and updates monthly tables
 * Run this daily via cron job
 */

// Include database connection


// Or use your connection details directly
$con = mysqli_connect("localhost","drm","JeFOMpnzFnWS34XvvX0ht8XTQ","ndrm");
if(!$con){
    die('Database connection failed: ' . mysqli_connect_error());
}

// Set timezone
date_default_timezone_set('Asia/Karachi');

// Set error logging
ini_set('display_errors', 0);
ini_set('log_errors', 1);
ini_set('error_log', '/home/webexcelspk/public_html/drm/cron_scripts/attendance_cron.log');

/**
 * Log function
 */
function writeLog($message) {
    $timestamp = date('Y-m-d H:i:s');
    $log_entry = "[$timestamp] $message";
    error_log($log_entry);
    echo $log_entry . PHP_EOL; // Also output to console
}

/**
 * Process late minutes from late_absent field
 */
function processLateMinutes($lateAbsent) {
    // late_absent contains time in H:MM format (e.g., "0:23", "4:47")
    if (empty($lateAbsent) || $lateAbsent == '0.0' || $lateAbsent == '0:0') {
        return [
            'lateHour' => 0,
            'lateMin' => 0,
            'totalLateMinutes' => 0
        ];
    }
    
    // Split by colon to get hours and minutes
    $timeParts = explode(':', $lateAbsent);
    $hours = isset($timeParts[0]) ? intval($timeParts[0]) : 0;
    $minutes = isset($timeParts[1]) ? intval($timeParts[1]) : 0;
    
    return [
        'lateHour' => $hours,
        'lateMin' => $minutes,
        'totalLateMinutes' => ($hours * 60) + $minutes
    ];
}

try {
    writeLog("=== Attendance Processing Started ===");
    
    // Set specific month to process (June 2025)
    $current_year = 2025;
    $current_month = 6; // June month
    $month_start_date = '2025-06-01'; // June 1st
    $current_date = '2025-06-30'; // June 30th (full month)
    
    writeLog("Processing attendance for JUNE 2025 from $month_start_date to $current_date");
    writeLog("Target Year: $current_year, Target Month: $current_month");
    
    // First check if any attendance data exists for current month
    $check_data_query = "
        SELECT COUNT(*) as total_records
        FROM webxl_attendance 
        WHERE date >= '$month_start_date' 
        AND date <= '$current_date'
        AND user_id IS NOT NULL
    ";
    
    $check_result = mysqli_query($con, $check_data_query);
    $check_row = mysqli_fetch_assoc($check_result);
    $total_available = $check_row['total_records'];
    
    writeLog("Total attendance records available for current month: $total_available");
    
    if ($total_available == 0) {
        writeLog("WARNING: No attendance records found for current month. Checking last month data...");
        
        // Check last month data as fallback
        $last_month = ($current_month == 1) ? 12 : $current_month - 1;
        $last_year = ($current_month == 1) ? $current_year - 1 : $current_year;
        $last_month_start = date('Y-m-01', mktime(0, 0, 0, $last_month, 1, $last_year));
        $last_month_end = date('Y-m-t', mktime(0, 0, 0, $last_month, 1, $last_year));
        
        $check_last_month = "
            SELECT COUNT(*) as total_records
            FROM webxl_attendance 
            WHERE date >= '$last_month_start' 
            AND date <= '$last_month_end'
            AND user_id IS NOT NULL
        ";
        
        $last_month_result = mysqli_query($con, $check_last_month);
        $last_month_row = mysqli_fetch_assoc($last_month_result);
        $last_month_total = $last_month_row['total_records'];
        
        writeLog("Last month ($last_month/$last_year) had $last_month_total records");
    }
    
    // First, reset monthly and history tables for current month
    writeLog("Resetting monthly tables for current month...");
    
    // Reset monthly table for current month
    $reset_monthly = "
        UPDATE webxl_attendance_month 
        SET lateHour = 0, lateMin = 0 
        WHERE month = '$current_month' AND year = '$current_year'
    ";
    mysqli_query($con, $reset_monthly);
    
    // Reset history table for current month
    $reset_history = "
        UPDATE webxl_attendance_month_history 
        SET lateHour = 0, lateMin = 0, last_update = NOW() 
        WHERE month = '$current_month' AND year = '$current_year'
    ";
    mysqli_query($con, $reset_history);
    
    // Fetch attendance records for current month (from 1st to current date)
    $attendance_query = "
        SELECT 
            id,
            user_id, 
            timeIn, 
            timeOut, 
            late_absent,
            meeting,
            branch,
            date
        FROM webxl_attendance 
        WHERE date >= '$month_start_date' 
        AND date <= '$current_date'
        AND user_id IS NOT NULL
        ORDER BY user_id, date
    ";
    
    $attendance_result = mysqli_query($con, $attendance_query);
    
    if (!$attendance_result) {
        throw new Exception("Error fetching attendance data: " . mysqli_error($con));
    }
    
    $processed_count = 0;
    $updated_monthly = 0;
    $updated_history = 0;
    $user_data = []; // Store cumulative data per user
    
    // Process all attendance records and accumulate data per user
    while ($attendance = mysqli_fetch_assoc($attendance_result)) {
        $user_id = $attendance['user_id'];
        $timeIn = $attendance['timeIn'];
        $timeOut = $attendance['timeOut'];
        $date = $attendance['date'];
        $branch = $attendance['branch'];
        $lateAbsent = trim($attendance['late_absent']); // Get late_absent value
        
        writeLog("Processing User ID: $user_id, Date: $date, TimeIn: $timeIn, Late_Absent: $lateAbsent");
        
        // Initialize user data if not exists
        if (!isset($user_data[$user_id])) {
            $user_data[$user_id] = [
                'totalLateHours' => 0,
                'totalLateMinutes' => 0,
                'totalLeaves' => 0, // Count of actual leaves (late_absent = "True")
                'branch' => $branch,
                'totalLateMinutesSum' => 0
            ];
        }
        
        // Count leave if timeIn is empty/null (absent) OR if late_absent is "True"
        if (empty($timeIn) || $timeIn == '0.0' || strtolower($lateAbsent) == 'true') {
            $user_data[$user_id]['totalLeaves']++;
            if (empty($timeIn) || $timeIn == '0.0') {
                writeLog("User ID: $user_id on $date - Leave counted (Absent - No time in data)");
            } else {
                writeLog("User ID: $user_id on $date - Leave counted (late_absent: True)");
            }
            $user_data[$user_id]['branch'] = $branch; // Keep latest branch even for absent days
            $processed_count++;
            continue; // Skip further processing for this record
        }
        
        // Process late minutes for late time calculation (only if present and has valid time data)
        if (!empty($lateAbsent) && $lateAbsent != '0.0' && $lateAbsent != '0:0' && $lateAbsent != 'no') {
            $lateData = processLateMinutes($lateAbsent);
            
            // Accumulate late data for this user
            $user_data[$user_id]['totalLateHours'] += $lateData['lateHour'];
            $user_data[$user_id]['totalLateMinutes'] += $lateData['lateMin'];
            $user_data[$user_id]['totalLateMinutesSum'] += $lateData['totalLateMinutes'];
            
            writeLog("User $user_id daily late: {$lateData['lateHour']}h {$lateData['lateMin']}m (from late_absent: $lateAbsent)");
        }
        else {
            writeLog("User ID: $user_id on $date - On time (late: $lateAbsent)");
        }
        
        $user_data[$user_id]['branch'] = $branch; // Keep latest branch
        $processed_count++;
    }
    
    writeLog("Finished processing daily records. Now updating monthly tables...");
    
    // Now update monthly and history tables with accumulated data
    foreach ($user_data as $user_id => $userData) {
        $totalLateHours = $userData['totalLateHours'];
        $totalLateMinutes = $userData['totalLateMinutes'];
        $actualLeaves = $userData['totalLeaves']; // Leaves from late_absent = "True"
        $branch = $userData['branch'];
        
        // Adjust minutes if over 60
        $totalLateHours += floor($totalLateMinutes / 60);
        $totalLateMinutes = $totalLateMinutes % 60;
        
        // CORRECTED LOGIC: Calculate leaves to store in tables
        // If actual leaves > 2, store actual count, otherwise store actual count (not default 2)
        $leavesToStore = $actualLeaves;
        
        writeLog("User $user_id - Late: {$totalLateHours}h {$totalLateMinutes}m, Actual Leaves: $actualLeaves, Leaves to Store: $leavesToStore");
        
        // Check if record exists in monthly table
        $monthly_check = "
            SELECT id, leaves 
            FROM webxl_attendance_month 
            WHERE user_id = '$user_id' 
            AND month = '$current_month' 
            AND year = '$current_year'
        ";
        
        $monthly_result = mysqli_query($con, $monthly_check);
        
        if (mysqli_num_rows($monthly_result) > 0) {
            // Update existing monthly record
            $update_monthly = "
                UPDATE webxl_attendance_month 
                SET 
                    lateHour = '$totalLateHours',
                    lateMin = '$totalLateMinutes',
                    leaves = '$leavesToStore',
                    branch = '$branch'
                WHERE user_id = '$user_id' 
                AND month = '$current_month' 
                AND year = '$current_year'
            ";
            
            if (mysqli_query($con, $update_monthly)) {
                $updated_monthly++;
                writeLog("Updated monthly record for User $user_id");
            } else {
                writeLog("Error updating monthly record for User $user_id: " . mysqli_error($con));
            }
        } else {
            // Insert new monthly record
            $insert_monthly = "
                INSERT INTO webxl_attendance_month 
                (user_id, lateHour, lateMin, halfLeave, leaves, branch, month, year) 
                VALUES 
                ('$user_id', '$totalLateHours', '$totalLateMinutes', NULL, '$leavesToStore', '$branch', '$current_month', '$current_year')
            ";
            
            if (mysqli_query($con, $insert_monthly)) {
                $updated_monthly++;
                writeLog("Inserted new monthly record for User $user_id");
            } else {
                writeLog("Error inserting monthly record for User $user_id: " . mysqli_error($con));
            }
        }
        
        // Check if record exists in history table
        $history_check = "
            SELECT id 
            FROM webxl_attendance_month_history 
            WHERE user_id = '$user_id' 
            AND month = '$current_month' 
            AND year = '$current_year'
        ";
        
        $history_result = mysqli_query($con, $history_check);
        
        if (mysqli_num_rows($history_result) > 0) {
            // Update existing history record
            $update_history = "
                UPDATE webxl_attendance_month_history 
                SET 
                    lateHour = '$totalLateHours',
                    lateMin = '$totalLateMinutes',
                    leaves = '$leavesToStore',
                    branch = '$branch',
                    last_update = NOW()
                WHERE user_id = '$user_id' 
                AND month = '$current_month' 
                AND year = '$current_year'
            ";
            
            if (mysqli_query($con, $update_history)) {
                $updated_history++;
                writeLog("Updated history record for User $user_id");
            } else {
                writeLog("Error updating history record for User $user_id: " . mysqli_error($con));
            }
        } else {
            // Insert new history record
            $insert_history = "
                INSERT INTO webxl_attendance_month_history 
                (user_id, lateHour, lateMin, halfLeave, leaves, branch, month, year, updated_by, last_update) 
                VALUES 
                ('$user_id', '$totalLateHours', '$totalLateMinutes', NULL, '$leavesToStore', '$branch', '$current_month', '$current_year', NULL, NOW())
            ";
            
            if (mysqli_query($con, $insert_history)) {
                $updated_history++;
                writeLog("Inserted new history record for User $user_id");
            } else {
                writeLog("Error inserting history record for User $user_id: " . mysqli_error($con));
            }
        }
    }
    
    writeLog("=== Processing Summary ===");
    writeLog("Total attendance records processed: $processed_count");
    writeLog("Total users processed: " . count($user_data));
    writeLog("Monthly records updated/inserted: $updated_monthly");
    writeLog("History records updated/inserted: $updated_history");
    writeLog("=== Attendance Processing Completed Successfully ===");
    
} catch (Exception $e) {
    writeLog("ERROR: " . $e->getMessage());
    writeLog("=== Attendance Processing Failed ===");
} finally {
    // Close database connection
    if ($con) {
        mysqli_close($con);
    }
}

?>