package ru.farvater.driver

import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalUriHandler

internal const val PRIVACY_PAGE = "/privacy"
internal const val ACCOUNT_DELETION_PAGE = "/account-deletion"

@Composable
internal fun PrivacyLinks() {
    val browser = LocalUriHandler.current
    var failed by remember { mutableStateOf(false) }
    val links = listOf(
        PRIVACY_PAGE to "Политика конфиденциальности",
        ACCOUNT_DELETION_PAGE to "Запросить удаление аккаунта",
    )
    links.forEach { (path, title) ->
        TextButton(onClick = {
            failed = runCatching { browser.openUri(BuildConfig.API_URL + path) }.isFailure
        }) { Text(title) }
    }
    if (failed) Feedback("Откройте веб-сайт WaySlate в браузере.", true)
}
