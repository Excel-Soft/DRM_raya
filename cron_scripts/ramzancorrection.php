<?php
$con = mysqli_connect("localhost", "drm", "JeFOMpnzFnWS34XvvX0ht8XTQ", "ndrm");
if (!$con) {
    die('Database connection failed: ' . mysqli_connect_error());
}

$startDate = "2025-02-19";
$branches = ["Sialkot", "Lahore"];

mysqli_begin_transaction($con);

try {
    foreach ($branches as $branch) {

        // 1) Set timeout = 18:00:00
        $sqlTimeout = "
            UPDATE webxl_attendance a
            INNER JOIN webxl_user u ON u.user_id = a.user_id
            SET a.timeOut = '18:00'
            WHERE a.`date` >= ?
              AND a.branch = ?
              AND u.branch = ?
              AND NOT FIND_IN_SET('54', REPLACE(u.roleId,' ',''))
              AND a.timeIn IS NOT NULL
        ";

        $stmt = mysqli_prepare($con, $sqlTimeout);
        if (!$stmt) {
            throw new Exception('Prepare failed (Timeout) for ' . $branch . ': ' . mysqli_error($con) . "\nSQL: " . $sqlTimeout);
        }

        mysqli_stmt_bind_param($stmt, "sss", $startDate, $branch, $branch);
        if (!mysqli_stmt_execute($stmt)) {
            throw new Exception("Execute failed (Timeout) for {$branch}: " . mysqli_stmt_error($stmt));
        }
        mysqli_stmt_close($stmt);

        // 2) Update late (late only if timeIn > 09:00:00)
        $sqlLate = "
    UPDATE webxl_attendance a
    INNER JOIN webxl_user u ON u.user_id = a.user_id
    SET a.`late_absent` =
        CASE
            WHEN a.timeIn IS NULL OR a.timeIn = '' THEN 'True'
            
            WHEN TIME(a.timeIn) > '09:00:00' THEN
                CONCAT(
                    FLOOR(TIME_TO_SEC(TIMEDIFF(TIME(a.timeIn), '09:00:00')) / 3600),
                    ':',
                    RIGHT(
                        CONCAT(
                            '00',
                            FLOOR( (TIME_TO_SEC(TIMEDIFF(TIME(a.timeIn), '09:00:00')) % 3600) / 60 )
                        ),
                        2
                    )
                )

            ELSE '0:00'
        END
    WHERE a.`date` >= ?
      AND a.branch = ?
      AND u.branch = ?
      AND NOT FIND_IN_SET('54', REPLACE(u.roleId,' ',''))
";

        $stmt = mysqli_prepare($con, $sqlLate);
        if (!$stmt) {
            throw new Exception('Prepare failed (Late) for ' . $branch . ': ' . mysqli_error($con) . "\nSQL: " . $sqlLate);
        }

        mysqli_stmt_bind_param($stmt, "sss", $startDate, $branch, $branch);
        if (!mysqli_stmt_execute($stmt)) {
            throw new Exception("Execute failed (Late) for {$branch}: " . mysqli_stmt_error($stmt));
        }
        mysqli_stmt_close($stmt);
    }

    mysqli_commit($con);
    echo "DONE: Updated timeOut & late from {$startDate} for Sialkot & Lahore (excluding users having role 54).\n";

} catch (Throwable $e) {
    mysqli_rollback($con);
    die("ERROR: " . $e->getMessage() . "\n");
}

mysqli_close($con);