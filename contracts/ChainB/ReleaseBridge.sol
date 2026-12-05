// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * @title ReleaseBridge
 * @dev 目標鏈側：Oracle 批次呼叫後釋放等額資產給接收者。
 *      - processedRequests 防止重複釋放（重放保護），整批冪等
 *      - 單一收款者失敗（合約拒收／gas 超限）不會讓整批 revert，
 *        款項改記入 pendingWithdrawals，由收款者自行提領
 *      - 流動性不足的請求不標記為已處理，Oracle 稍後重試
 */
contract ReleaseBridge {
    struct Release {
        bytes32 requestId;
        address payable recipient;
        uint256 amount;
        uint256 nonce;
    }

    /// @dev 推送轉帳給收款者的 gas 上限，避免惡意收款合約耗盡整批 gas
    uint256 public constant PUSH_GAS_LIMIT = 50000;
    /// @dev 呼叫前必須保留的 gas；不足時整筆 revert，避免因 gas 偏低而誤判為收款失敗
    uint256 private constant MIN_GAS_PER_PUSH = 100000;

    address public immutable oracle;
    mapping(bytes32 => bool) public processedRequests;
    mapping(address => uint256) public pendingWithdrawals;
    uint256 public totalPending;

    event CrossChainReleased(bytes32 indexed requestId, address indexed recipient, uint256 amount, uint256 nonce);
    event ReleaseDeferred(bytes32 indexed requestId, address indexed recipient, uint256 amount, uint256 nonce);
    event InsufficientFunds(bytes32 indexed requestId, uint256 amount);
    event Withdrawn(address indexed account, address indexed to, uint256 amount);

    modifier onlyOracle() {
        require(msg.sender == oracle, "Not oracle");
        _;
    }

    constructor(address _oracle) {
        require(_oracle != address(0), "Invalid oracle");
        oracle = _oracle;
    }

    /**
     * @dev Oracle 呼叫此函數完成一批跨鏈釋放（依陣列順序，FIFO）
     */
    function releaseBatch(Release[] calldata items) external onlyOracle {
        for (uint256 i = 0; i < items.length; i++) {
            Release calldata item = items[i];
            if (processedRequests[item.requestId]) continue;
            if (address(this).balance - totalPending < item.amount) {
                emit InsufficientFunds(item.requestId, item.amount);
                continue;
            }

            processedRequests[item.requestId] = true; // effects 先於 interaction

            if (_push(item.recipient, item.amount)) {
                emit CrossChainReleased(item.requestId, item.recipient, item.amount, item.nonce);
            } else {
                pendingWithdrawals[item.recipient] += item.amount;
                totalPending += item.amount;
                emit ReleaseDeferred(item.requestId, item.recipient, item.amount, item.nonce);
            }
        }
    }

    /**
     * @dev 提領推送失敗的款項（pull payment）
     */
    function withdraw(address payable to) external {
        uint256 amount = pendingWithdrawals[msg.sender];
        require(amount > 0, "Nothing to withdraw");
        pendingWithdrawals[msg.sender] = 0;
        totalPending -= amount;
        emit Withdrawn(msg.sender, to, amount);
        (bool ok, ) = to.call{value: amount}("");
        require(ok, "Withdraw failed");
    }

    function _push(address to, uint256 amount) private returns (bool ok) {
        require(gasleft() >= MIN_GAS_PER_PUSH, "Insufficient gas for push");
        uint256 gasCap = PUSH_GAS_LIMIT;
        // 不複製 returndata，避免收款合約以超大回傳資料耗盡 gas
        assembly {
            ok := call(gasCap, to, amount, 0, 0, 0, 0)
        }
    }

    function deposit() external payable {}

    function getBalance() external view returns (uint256) {
        return address(this).balance;
    }

    receive() external payable {}
}
