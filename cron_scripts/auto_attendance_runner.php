<?php

include_once('/home/webexcelspk/public_html/drm/layouts/func.php');

function isAutoAttendanceEnabled($con)
{
    $res = mysqli_query($con, "SELECT is_enabled FROM attendance_auto_settings WHERE id = 1 LIMIT 1");
    if ($res && mysqli_num_rows($res) > 0) {
        $row = mysqli_fetch_assoc($res);
        return (int)$row['is_enabled'] === 1;
    }
    return false;
}

function disableAutoAttendance($con)
{
    mysqli_query($con, "
        INSERT INTO attendance_auto_settings (id, is_enabled, enabled_at, updated_at)
        VALUES (1, 0, NULL, NOW())
        ON DUPLICATE KEY UPDATE
            is_enabled = 0,
            enabled_at = NULL,
            updated_at = NOW()
    ");
}

$day = (int)date('j');
$hour = (int)date('G');
$isFinal = in_array('--final', $argv ?? []);
$processFile = '/home/webexcelspk/public_html/drm/layouts/process_zkt_attendance.php';

if (!file_exists($processFile)) {
    exit("process_zkt_attendance.php not found\n");
}

if (!isset($con) || !$con) {
    exit("Database connection not available\n");
}

if (!isAutoAttendanceEnabled($con)) {
    exit("Auto attendance is disabled\n");
}

if ($day === 1) {
    disableAutoAttendance($con);
    exit("Auto attendance disabled on 1st date\n");
}

if ($isFinal) {
    if ($day === 30 && $hour === 23) {
        $_SERVER['REQUEST_METHOD'] = 'POST';
        include($processFile);
        exit;
    }

    exit("Final run condition not matched\n");
}

if ($day >= 1 && $day <= 30) {
    $_SERVER['REQUEST_METHOD'] = 'POST';
    include($processFile);
    exit;
}

exit("No run condition matched\n");
?>