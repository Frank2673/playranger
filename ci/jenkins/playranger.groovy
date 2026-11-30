// PlayRanger Jenkins Shared Library
// 用法：
//   @Library('playranger') _
//   playranger(gameUrl: 'http://localhost:8080', authorizationFile: 'auth.json',
//              goal: '找到所有可复现的缺陷', maxSteps: 50,
//              failOn: 'blocker,critical', allow: 0)
//
// 依赖：agent 上已安装 Python 3.11+ 与 playranger（pip install -e .）

def call(Map config = [:]) {
    def gameUrl = config.get('gameUrl', '')
    def authorizationFile = config.get('authorizationFile', '')
    def goal = config.get('goal', '找到所有可复现的缺陷')
    def maxSteps = config.get('maxSteps', 50)
    def failOn = config.get('failOn', 'blocker,critical')
    def allow = config.get('allow', 0)
    def outDir = config.get('outDir', 'output/ci')
    def runDir = config.get('runDir', 'output/ci-run')

    if (!gameUrl) {
        error('playranger: gameUrl 必填')
    }
    if (!authorizationFile?.toString()?.trim()) {
        error('playranger: authorizationFile 必填；必须显式提供授权 JSON 路径，禁止静默省略或从环境变量隐式授权')
    }

    return {
        stage('PlayRanger 试玩') {
            // 参数只经 Jenkins withEnv 传递；shell 中统一使用带引号的环境变量展开。
            // authorizationFile 来自显式配置，不读取任何隐式授权环境变量。
            withEnv([
                'PLAYRANGER_CI=1',
                "PLAYRANGER_GAME_URL=${gameUrl}",
                "PLAYRANGER_AUTHORIZATION_FILE=${authorizationFile}",
                "PLAYRANGER_GOAL=${goal}",
                "PLAYRANGER_MAX_STEPS=${maxSteps}",
                "PLAYRANGER_RUN_DIR=${runDir}",
            ]) {
                catchError(buildResult: 'SUCCESS', stageResult: 'FAILURE') {
                    sh '''
                        playranger test "$PLAYRANGER_GAME_URL" \
                          --authorization-file "$PLAYRANGER_AUTHORIZATION_FILE" \
                          --goal "$PLAYRANGER_GOAL" \
                          --max-steps "$PLAYRANGER_MAX_STEPS" \
                          --ci --perf \
                          --output "$PLAYRANGER_RUN_DIR"
                    '''
                }
            }
        }

        stage('缺陷门禁') {
            withEnv([
                "PLAYRANGER_BUGS_DIR=${runDir}/bugs",
                "PLAYRANGER_OUT_DIR=${outDir}",
                "PLAYRANGER_FAIL_ON=${failOn}",
                "PLAYRANGER_ALLOW=${allow}",
            ]) {
                catchError(buildResult: 'SUCCESS', stageResult: 'FAILURE') {
                    sh '''
                        python tools/ci_report.py \
                          --bugs "$PLAYRANGER_BUGS_DIR" \
                          --out-dir "$PLAYRANGER_OUT_DIR" \
                          --fail-on "$PLAYRANGER_FAIL_ON" \
                          --allow "$PLAYRANGER_ALLOW"
                    '''
                }
            }
        }

        stage('归档报告') {
            junit allowEmptyResults: true, testResults: "${outDir}/junit.xml"
            archiveArtifacts artifacts: "${outDir}/**", allowEmptyArchive: true
            archiveArtifacts artifacts: "${runDir}/bugs/**", allowEmptyArchive: true
        }
    }
}
