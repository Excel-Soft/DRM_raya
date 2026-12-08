<?php
// Load database configuration
require_once('/home/webexcelspk/public_html/api/db.php'); // Adjust if your db.php is in a different location

// Set error logging
ini_set('display_errors', 0);
ini_set('log_errors', 1);
ini_set('error_log', '/home/webexcelspk/public_html/drm/cron_scripts/support_cron.log');

// Log script start
error_log("Customer support cron started at " . date('Y-m-d H:i:s'));

$query = "SELECT w.id, w.com_id, w.user_id, w.data_send, w.created_at, w.updated_at, 
          c.cname, c.contact, c.abAccount, c.city, c.address, 
          u.name AS user_name, u.email AS user_email,
          cd.email AS company_email
          FROM `webxl_customer_support_api` w
          LEFT JOIN `webxl_company` c ON w.com_id = c.id
          LEFT JOIN `webxl_user` u ON w.user_id = u.user_id
          LEFT JOIN `webxl_com_detail` cd ON w.com_id = cd.com_id
          WHERE w.data_send = 0
          ORDER BY w.id DESC
          LIMIT 1000";

$result = mysqli_query($con, $query);

if (!$result) {
    error_log("Query error: " . mysqli_error($con));
    exit;
}

$count = mysqli_num_rows($result);
error_log("Found $count records to process");

if ($count > 0) {
    $success_count = 0;
    $error_count = 0;
    
    while ($row = mysqli_fetch_assoc($result)) {
        // Prepare data for the API
        $post_data = [
            "drm_user_id" => $row['user_id'],
            "name" => $row['user_name'],
            "email" => $row['company_email'],
            "cname" => $row['cname'],
            "com_id" => $row['com_id']
        ];
        
        // Send data to the external API
        $api_url = "https://xlserp.com/customersupport/api/insert-new-customer";
        
        // Initialize cURL
        $ch = curl_init($api_url);
        
        // Set cURL options
        curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
        curl_setopt($ch, CURLOPT_POST, true);
        curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode($post_data));
        curl_setopt($ch, CURLOPT_HTTPHEADER, [
            'Content-Type: application/json'
        ]);
        
        // Execute cURL request
        $response = curl_exec($ch);
        $http_code = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        
        // Log the response for debugging
        error_log("API Response for ID {$row['id']}: HTTP $http_code - $response");
        
        // Parse the response to check for success
        $response_data = json_decode($response, true);
        $is_success = false;
        
        // Check if HTTP status code is successful AND the API response indicates success
        if ($http_code >= 200 && $http_code < 300) {
            // Additional check for API-level success (if API returns success flag)
            if (isset($response_data['success']) && $response_data['success'] === true) {
                $is_success = true;
            } elseif (!isset($response_data['success'])) {
                // If no success flag in response, just rely on HTTP code
                $is_success = true;
            }
        }
        
        // Escape the response string for database insertion
        $escaped_response = mysqli_real_escape_string($con, $response);
        
        // Update the record
        if ($is_success) {
            // Success case: set data_send to 1 and save response
            $update_query = "UPDATE webxl_customer_support_api 
                             SET data_send = 1, 
                                 api_response = '$escaped_response' 
                             WHERE id = " . $row['id'];
            
            if (mysqli_query($con, $update_query)) {
                $success_count++;
                error_log("Successfully updated record ID {$row['id']}");
            } else {
                $error_count++;
                error_log("Failed to update record ID {$row['id']}: " . mysqli_error($con));
            }
        } else {
            // Failure case: keep data_send as 0 but still save response
            $update_query = "UPDATE webxl_customer_support_api 
                             SET api_response = '$escaped_response' 
                             WHERE id = " . $row['id'];
            
            if (mysqli_query($con, $update_query)) {
                $error_count++;
                error_log("API call failed for record ID {$row['id']}, response saved, data_send unchanged");
            } else {
                $error_count++;
                error_log("Failed to update record ID {$row['id']}: " . mysqli_error($con));
            }
        }
    }
    
    error_log("Processing complete. Success: $success_count, Error: $error_count");
} else {
    error_log("No records found with data_send=0");
}

mysqli_close($con);