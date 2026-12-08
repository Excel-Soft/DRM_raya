<?php

if (!isset($_SERVER['REQUEST_METHOD'])) {
    $_SERVER['REQUEST_METHOD'] = 'POST';
}

if (!isset($_REQUEST['action'])) {
    $_REQUEST['action'] = '';
}

if (!isset($_POST['action'])) {
    $_POST['action'] = '';
}

include_once('/home/webexcelspk/public_html/drm/layouts/func.php');

if (!isset($con) || !$con) {
    exit("Database connection not available\n");
}

$todayDay = (int)date('j');

if ($todayDay === 1) {
    mysqli_query($con, "
        INSERT INTO attendance_auto_settings (id, is_enabled, enabled_at, updated_at)
        VALUES (1, 0, NULL, NOW())
        ON DUPLICATE KEY UPDATE
            is_enabled = 0,
            enabled_at = NULL,
            updated_at = NOW()
    ");
}

echo "Auto attendance disable script executed\n";
?>